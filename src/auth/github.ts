import type { Env } from "../types";
import { isCurrentGitHubOrganizationOwner } from "./github-app";

const OAUTH_COOKIE = "__Host-auxqent_oauth";
const SESSION_COOKIE = "__Host-auxqent_session";
const SESSION_ABSOLUTE_MS = 24 * 60 * 60 * 1000;
const SESSION_IDLE_MS = 60 * 60 * 1000;
const STATE_MAX_AGE_MS = 10 * 60 * 1000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface GitHubIdentity {
  email: string;
  displayName: string | null;
  githubUserId: string;
  githubLogin: string;
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function cookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie") || "";
  for (const item of header.split(";")) {
    const index = item.indexOf("=");
    if (index < 0) continue;
    if (item.slice(0, index).trim() === name) return item.slice(index + 1).trim();
  }
  return null;
}

function appendCookie(headers: Headers, value: string): void {
  headers.append("set-cookie", value);
}

function clearCookie(headers: Headers, name: string): void {
  appendCookie(headers, `${name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
}

function configReady(env: Env): boolean {
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET ||
      !env.OAUTH_STATE_SIGNING_KEY || env.OAUTH_STATE_SIGNING_KEY.length < 32 ||
      !env.GITHUB_ORG || !env.APP_ORIGIN ||
      !env.GITHUB_APP_ID || !/^\d+$/.test(env.GITHUB_APP_ID) ||
      !env.GITHUB_APP_INSTALLATION_ID || !/^\d+$/.test(env.GITHUB_APP_INSTALLATION_ID) ||
      !env.GITHUB_APP_PRIVATE_KEY || !/BEGIN (?:RSA )?PRIVATE KEY/.test(env.GITHUB_APP_PRIVATE_KEY)) return false;
  try {
    const origin = new URL(env.APP_ORIGIN);
    return origin.protocol === "https:" && origin.origin === env.APP_ORIGIN &&
      !origin.username && !origin.password;
  } catch {
    return false;
  }
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function signState(payload: string, secret: string): Promise<string> {
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(payload));
  return `${payload}.${base64url(new Uint8Array(signature))}`;
}

async function verifyState(value: string, secret: string): Promise<Record<string, unknown> | null> {
  try {
    const split = value.lastIndexOf(".");
    if (split < 1) return null;
    const payload = value.slice(0, split);
    const signature = fromBase64url(value.slice(split + 1));
    if (signature.length !== 32 || !payload || payload.length > 2048) return null;
    const signatureBuffer = new Uint8Array(signature).buffer as ArrayBuffer;
    const payloadBuffer = encoder.encode(payload).buffer as ArrayBuffer;
    const valid = await crypto.subtle.verify("HMAC", await hmacKey(secret), signatureBuffer, payloadBuffer);
    if (!valid) return null;
    const parsed: unknown = JSON.parse(decoder.decode(fromBase64url(payload)));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

async function sha256(value: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
}

async function keyedHash(value: string, secret: string): Promise<string> {
  const digest = await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(value));
  return base64url(new Uint8Array(digest));
}

function urlPath(request: Request): string {
  return new URL(request.url).pathname;
}

async function enforceAuthRateLimit(env: Env, request: Request): Promise<boolean> {
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip) return false;
  const ipHash = await keyedHash(`rate-limit:${urlPath(request)}:${ip}`, env.OAUTH_STATE_SIGNING_KEY!);
  const now = Date.now();
  const windowStart = new Date(Math.floor(now / 600_000) * 600_000).toISOString();
  await env.DB.prepare("INSERT INTO auth_rate_limits (ip_hash, window_start, request_count, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT(ip_hash) DO UPDATE SET request_count = CASE WHEN auth_rate_limits.window_start = excluded.window_start THEN auth_rate_limits.request_count + 1 ELSE 1 END, window_start = excluded.window_start, updated_at = excluded.updated_at")
    .bind(ipHash, windowStart, new Date(now).toISOString()).run();
  const row = await env.DB.prepare("SELECT request_count AS requestCount FROM auth_rate_limits WHERE ip_hash = ?")
    .bind(ipHash).first<{ requestCount: number }>();
  await env.DB.prepare("DELETE FROM auth_rate_limits WHERE updated_at < ?")
    .bind(new Date(now - 24 * 60 * 60 * 1000).toISOString()).run();
  return Boolean(row && row.requestCount <= 10);
}
async function audit(env: Env, request: Request, event: string, identity?: GitHubIdentity, detailCode?: string): Promise<void> {
  const ip = request.headers.get("cf-connecting-ip");
  const ipHash = ip ? await keyedHash(`audit:${ip}`, env.OAUTH_STATE_SIGNING_KEY || "") : null;
  await env.DB.prepare(`INSERT INTO auth_audit_log
    (id, event, github_user_id, github_login, client_ip_hash, user_agent, detail_code)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), event, identity?.githubUserId || null, identity?.githubLogin || null,
      ipHash, (request.headers.get("user-agent") || "").slice(0, 300) || null, detailCode || null).run();
}

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  for (const item of cookies) headers.append("set-cookie", item);
  return new Response(null, { status: 302, headers });
}

function htmlError(message: string, status = 400): Response {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sign-in unavailable</title><body><main><h1>Sign-in unavailable</h1><p>${message}</p><a href="/">Return to aûXQént AI Office</a></main></body></html>`, {
    status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" },
  });
}

async function githubJson<T>(url: string, token: string): Promise<T> {
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "auxqent-ai-office" },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("GITHUB_API_REJECTED");
  return await response.json() as T;
}

async function exchangeCode(env: Env, code: string, verifier: string): Promise<string> {
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: `${env.APP_ORIGIN}/auth/callback`,
      code_verifier: verifier,
    }),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("TOKEN_EXCHANGE_REJECTED");
  const result = await response.json() as { access_token?: string; error?: string };
  if (!result.access_token || result.error) throw new Error("TOKEN_EXCHANGE_REJECTED");
  return result.access_token;
}

async function resolveGitHubIdentity(env: Env, token: string): Promise<GitHubIdentity> {
  const user = await githubJson<{ id: number; login: string; name?: string | null }>("https://api.github.com/user", token);
  if (!Number.isSafeInteger(user.id) || !user.login) throw new Error("GITHUB_IDENTITY_INVALID");
  const emails = await githubJson<Array<{ email: string; primary: boolean; verified: boolean }>>("https://api.github.com/user/emails", token);
  const primary = emails.find((entry) => entry.primary && entry.verified && typeof entry.email === "string");
  if (!primary) throw new Error("VERIFIED_EMAIL_REQUIRED");
  const membership = await githubJson<{ state?: string; role?: string }>(
    `https://api.github.com/user/memberships/orgs/${encodeURIComponent(env.GITHUB_ORG || "")}`, token,
  );
  if (membership.state !== "active" || membership.role !== "admin") throw new Error("ORG_OWNER_REQUIRED");
  return {
    email: primary.email.trim().toLowerCase(),
    displayName: typeof user.name === "string" && user.name.trim() ? user.name.trim() : user.login,
    githubUserId: String(user.id),
    githubLogin: user.login,
  };
}

export async function hasWorkspaceAdmission(_env: Env, _identity: GitHubIdentity): Promise<boolean> {
  // resolveGitHubIdentity has already verified active GitHub organization owner status.
  // D1 membership is provisioned after bootstrap and never substitutes for live GitHub role.
  return true;
}

export async function readGitHubSession(request: Request, env: Env): Promise<GitHubIdentity | null> {
  const raw = cookie(request, SESSION_COOKIE);
  if (!raw || raw.length > 128) return null;
  const sessionHash = await sha256(raw);
  const now = Date.now();
  const row = await env.DB.prepare(`SELECT github_user_id AS githubUserId, github_login AS githubLogin,
      email, display_name AS displayName, last_seen_at AS lastSeenAt, expires_at AS expiresAt, revoked_at AS revokedAt
    FROM auth_sessions WHERE session_hash = ?`)
    .bind(sessionHash).first<{
      githubUserId: string; githubLogin: string; email: string; displayName: string | null;
      lastSeenAt: string; expiresAt: string; revokedAt: string | null;
    }>();
  const expiresAt = Date.parse(row?.expiresAt || "");
  const lastSeenAt = Date.parse(row?.lastSeenAt || "");
  if (!row || row.revokedAt || !Number.isFinite(expiresAt) || !Number.isFinite(lastSeenAt) ||
      lastSeenAt > now + 30_000 || expiresAt <= now || now - lastSeenAt > SESSION_IDLE_MS) return null;
  if (now - Date.parse(row.lastSeenAt) > 5 * 60 * 1000) {
    await env.DB.prepare("UPDATE auth_sessions SET last_seen_at = ? WHERE session_hash = ? AND revoked_at IS NULL")
      .bind(new Date(now).toISOString(), sessionHash).run();
  }
  return { githubUserId: row.githubUserId, githubLogin: row.githubLogin, email: row.email, displayName: row.displayName };
}

export async function handleGitHubAuthRoute(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/auth/")) return null;
  if (url.pathname === "/auth/session" && request.method === "GET") {
    try {
      const identity = await readGitHubSession(request, env);
      const isOwner = identity ? await isCurrentGitHubOrganizationOwner(env, identity) : false;
      return new Response(JSON.stringify(identity && isOwner
        ? { authenticated: true, canBootstrap: true, user: { login: identity.githubLogin, displayName: identity.displayName } }
        : { authenticated: false, canBootstrap: false }), {
        status: 200, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
      });
    } catch {
      return new Response(JSON.stringify({ authenticated: false, canBootstrap: false }), {
        status: 503, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }
  }

  if (url.pathname === "/auth/logout" && request.method === "POST") {
    const expectedOrigin = env.APP_ORIGIN || url.origin;
    if (request.headers.get("origin") !== expectedOrigin) {
      return new Response("Forbidden", { status: 403, headers: { "cache-control": "no-store" } });
    }
    const raw = cookie(request, SESSION_COOKIE);
    if (raw && raw.length <= 128) {
      try {
        const sessionHash = await sha256(raw);
        const clientIp = request.headers.get("cf-connecting-ip");
        const signingKey = env.OAUTH_STATE_SIGNING_KEY;
        const clientIpHash = clientIp && signingKey && signingKey.length >= 32
          ? await keyedHash(`audit:${clientIp}`, signingKey) : null;
        await env.DB.batch([
          env.DB.prepare("INSERT INTO auth_audit_log (id, event, github_user_id, github_login, client_ip_hash, user_agent, detail_code) SELECT ?, 'logout', github_user_id, github_login, ?, ?, 'USER_LOGOUT' FROM auth_sessions WHERE session_hash = ?")
            .bind(crypto.randomUUID(), clientIpHash, (request.headers.get("user-agent") || "").slice(0, 300) || null, sessionHash),
          env.DB.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE session_hash = ? AND revoked_at IS NULL")
            .bind(new Date().toISOString(), sessionHash),
        ]);
      } catch {
        return new Response("Sign-out could not be completed. Retry the request.", {
          status: 503, headers: { "cache-control": "no-store" },
        });
      }
    }
    const headers = new Headers({ location: "/", "cache-control": "no-store" });
    clearCookie(headers, SESSION_COOKIE);
    return new Response(null, { status: 303, headers });
  }

  if (!configReady(env)) return htmlError("GitHub sign-in has not been configured by the workspace owner.", 503);

  if (url.pathname === "/auth/login" && request.method === "GET") {
    try {
      if (!(await enforceAuthRateLimit(env, request))) return htmlError("Too many sign-in attempts. Wait before trying again.", 429);
    } catch {
      return htmlError("Sign-in protection is temporarily unavailable.", 503);
    }
    const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(verifier))));
    const payload = base64url(encoder.encode(JSON.stringify({ state, verifier, issuedAt: Date.now() })));
    const signed = await signState(payload, env.OAUTH_STATE_SIGNING_KEY!);
    const authUrl = new URL("https://github.com/login/oauth/authorize");
    authUrl.searchParams.set("client_id", env.GITHUB_CLIENT_ID!);
    authUrl.searchParams.set("redirect_uri", `${env.APP_ORIGIN}/auth/callback`);
    authUrl.searchParams.set("scope", "read:org user:email");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("allow_signup", "false");
    try { await audit(env, request, "login_started"); } catch { return htmlError("Sign-in is temporarily unavailable.", 503); }
    return redirect(authUrl.toString(), [`${OAUTH_COOKIE}=${signed}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax`]);
  }

  if (url.pathname === "/auth/callback" && request.method === "GET") {
    try {
      if (!(await enforceAuthRateLimit(env, request))) return htmlError("Too many sign-in attempts. Wait before trying again.", 429);
    } catch {
      return htmlError("Sign-in protection is temporarily unavailable.", 503);
    }
    const clear = `${OAUTH_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
    const code = url.searchParams.get("code") || "";
    const returnedState = url.searchParams.get("state") || "";
    const signedCookie = cookie(request, OAUTH_COOKIE);
    if (!code || code.length > 512 || !returnedState || returnedState.length > 128 ||
        !signedCookie || signedCookie.length > 4096) {
      return redirect("/?auth_error=invalid_callback", [clear]);
    }
    const stateData = await verifyState(signedCookie, env.OAUTH_STATE_SIGNING_KEY!);
    const issuedAt = stateData?.issuedAt;
    const verifier = typeof stateData?.verifier === "string" ? stateData.verifier : "";
    if (!stateData ||
        typeof stateData.state !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(returnedState) ||
        stateData.state !== returnedState ||
        !/^[A-Za-z0-9_-]{43}$/.test(verifier) ||
        typeof issuedAt !== "number" || !Number.isFinite(issuedAt) ||
        Date.now() - issuedAt > STATE_MAX_AGE_MS || issuedAt > Date.now() + 30_000) {
      try { await audit(env, request, "login_failed", undefined, "STATE_INVALID"); } catch { /* avoid leaking details */ }
      return redirect("/?auth_error=invalid_state", [clear]);
    }
    try {
      const token = await exchangeCode(env, code, verifier);
      const identity = await resolveGitHubIdentity(env, token);
      if (!(await hasWorkspaceAdmission(env, identity))) {
        await audit(env, request, "login_denied", identity, "APPLICATION_MEMBERSHIP_REQUIRED");
        return redirect("/?auth_error=access_denied", [clear]);
      }
      const rawSession = base64url(crypto.getRandomValues(new Uint8Array(32)));
      const sessionHash = await sha256(rawSession);
      const now = Date.now();
      const expiresAt = new Date(now + SESSION_ABSOLUTE_MS).toISOString();
      const clientIp = request.headers.get("cf-connecting-ip");
      const clientIpHash = clientIp ? await keyedHash(`audit:${clientIp}`, env.OAUTH_STATE_SIGNING_KEY!) : null;
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO auth_sessions
          (session_hash, github_user_id, github_login, email, display_name, last_seen_at, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .bind(sessionHash, identity.githubUserId, identity.githubLogin, identity.email, identity.displayName,
            new Date(now).toISOString(), expiresAt),
        env.DB.prepare(`INSERT INTO auth_audit_log
          (id, event, github_user_id, github_login, client_ip_hash, user_agent, detail_code)
          VALUES (?, 'login_succeeded', ?, ?, ?, ?, 'OAUTH_CALLBACK')`)
          .bind(crypto.randomUUID(), identity.githubUserId, identity.githubLogin, clientIpHash,
            (request.headers.get("user-agent") || "").slice(0, 300) || null),
      ]);
      return redirect("/", [
        clear,
        `${SESSION_COOKIE}=${rawSession}; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax`,
      ]);
    } catch (error) {
      const failureCode = error instanceof Error ? error.message : "UNKNOWN_AUTH_FAILURE";
      const safeCodes = new Set([
        "TOKEN_EXCHANGE_REJECTED",
        "GITHUB_API_REJECTED",
        "GITHUB_IDENTITY_INVALID",
        "VERIFIED_EMAIL_REQUIRED",
        "ORG_OWNER_REQUIRED",
      ]);
      const detailCode = safeCodes.has(failureCode) ? failureCode : "AUTHENTICATION_FAILED";
      try { await audit(env, request, "login_failed", undefined, detailCode); } catch { /* do not expose audit failures */ }
      const publicCode = detailCode === "TOKEN_EXCHANGE_REJECTED" ? "token_exchange_failed"
        : detailCode === "GITHUB_API_REJECTED" ? "github_api_unavailable"
        : detailCode === "VERIFIED_EMAIL_REQUIRED" ? "verified_email_required"
        : detailCode === "ORG_OWNER_REQUIRED" ? "owner_access_required"
        : "sign_in_failed";
      return redirect(`/?auth_error=${publicCode}`, [clear]);
    }
  }

  return new Response("Method not allowed", { status: 405, headers: { allow: "GET, POST", "cache-control": "no-store" } });
}
