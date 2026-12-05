import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import { handleGitHubAuthRoute, hasWorkspaceAdmission, readGitHubSession, type GitHubIdentity } from "../src/auth/github";

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function signedOAuthCookie(state: string, verifier: string, issuedAt: number, secret: string): Promise<string> {
  const payload = base64url(new TextEncoder().encode(JSON.stringify({ state, verifier, issuedAt })));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return `__Host-auxqent_oauth=${payload}.${base64url(new Uint8Array(signature))}`;
}

async function sessionCookie(value: string): Promise<string> {
  return `__Host-auxqent_session=${value}`;
}

function database(row: unknown): Env & { first: ReturnType<typeof vi.fn>; run: ReturnType<typeof vi.fn>; prepare: ReturnType<typeof vi.fn> } {
  const first = vi.fn(async () => row);
  const run = vi.fn(async () => ({ meta: { changes: 1 } }));
  const prepare = vi.fn(() => {
    const statement = {
      bind: vi.fn(() => statement),
      first,
      run,
    };
    return statement;
  });
  return { DB: { prepare }, first, run, prepare } as unknown as Env & { first: typeof first; run: typeof run; prepare: typeof prepare };
}



describe("GitHub OAuth login initiation", () => {
  function loginEnv(row: unknown = { requestCount: 1 }) {
    return {
      ...database(row),
      GITHUB_CLIENT_ID: "public-client-id",
      GITHUB_CLIENT_SECRET: "test-client-secret",
      GITHUB_ORG: "XuQ-Official-Organization",
      OAUTH_STATE_SIGNING_KEY: "test-state-signing-key-with-at-least-32-bytes",
      APP_ORIGIN: "https://office.example.test",
    } as never;
  }

  it("redirects to GitHub with PKCE S256 and a protected state cookie", async () => {
    const env = loginEnv();
    const request = new Request("https://office.example.test/auth/login", {
      headers: { "cf-connecting-ip": "203.0.113.10" },
    });
    const response = await handleGitHubAuthRoute(request, env);
    expect(response?.status).toBe(302);
    const location = new URL(response?.headers.get("location") || "");
    expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(location.searchParams.get("scope")).toBe("read:org user:email");
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(location.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(response?.headers.get("set-cookie")).toContain("HttpOnly");
    expect(response?.headers.get("set-cookie")).toContain("Secure");
    expect(response?.headers.get("set-cookie")).toContain("SameSite=Lax");
    const cookieValue = (response?.headers.get("set-cookie") || "").split(";")[0]?.split("=").slice(1).join("=") || "";
    const payloadPart = cookieValue.slice(0, cookieValue.lastIndexOf("."));
    const normalized = payloadPart.replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(new TextDecoder().decode(
      Uint8Array.from(atob(normalized + "=".repeat((4 - normalized.length % 4) % 4)), (char) => char.charCodeAt(0)),
    )) as { state: string; verifier: string };
    const expectedChallenge = base64url(new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload.verifier)),
    ));
    expect(location.searchParams.get("state")).toBe(payload.state);
    expect(location.searchParams.get("code_challenge")).toBe(expectedChallenge);
  });


  it("completes a verified GitHub callback without persisting the provider token", async () => {
    const secret = "test-state-signing-key-with-at-least-32-bytes";
    const prepared: Array<{ sql: string; values: unknown[] }> = [];
    const DB = {
      prepare(sql: string) {
        const entry = { sql, values: [] as unknown[] };
        prepared.push(entry);
        const statement = {
          bind(...values: unknown[]) { entry.values = values; return statement; },
          first: async () => sql.includes("request_count")
            ? { requestCount: 1 }
            : sql.includes("SELECT 1 AS allowed") ? { allowed: 1 } : null,
          run: async () => ({ success: true }),
        };
        return statement;
      },
      batch: vi.fn(async () => ({ success: true })),
    };
    const env = {
      DB,
      GITHUB_CLIENT_ID: "public-client-id",
      GITHUB_CLIENT_SECRET: "test-client-secret",
      GITHUB_ORG: "XuQ-Official-Organization",
      OAUTH_STATE_SIGNING_KEY: secret,
      APP_ORIGIN: "https://office.example.test",
    } as never;
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const oauthCookie = await signedOAuthCookie(state, verifier, Date.now(), secret);
    const tokenExchangeBodies: Array<{ code_verifier?: string; redirect_uri?: string }> = [];
    const requestPolicies: Array<{ redirect: RequestRedirect | undefined; cache: RequestCache | undefined }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requestPolicies.push({ redirect: init?.redirect, cache: init?.cache });
      const url = String(input);
      if (url === "https://github.com/login/oauth/access_token") {
        tokenExchangeBodies.push(JSON.parse(String(init?.body)) as { code_verifier?: string; redirect_uri?: string });
        return new Response(JSON.stringify({ access_token: "mock-provider-token" }), { status: 200 });
      }
      if (url === "https://api.github.com/user") {
        return new Response(JSON.stringify({ id: 98765, login: "test-user", name: "Test User" }), { status: 200 });
      }
      if (url === "https://api.github.com/user/emails") {
        return new Response(JSON.stringify([{ email: "member@example.test", primary: true, verified: true }]), { status: 200 });
      }
      if (url.endsWith("/user/memberships/orgs/XuQ-Official-Organization")) {
        return new Response(JSON.stringify({ state: "active" }), { status: 200 });
      }
      throw new Error("Unexpected GitHub request");
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const request = new Request(
        `https://office.example.test/auth/callback?code=one-time-code&state=${encodeURIComponent(state)}`,
        { headers: { "cf-connecting-ip": "203.0.113.10", cookie: oauthCookie, "user-agent": "test-agent" } },
      );
      const response = await handleGitHubAuthRoute(request, env);
      expect(response?.status).toBe(302);
      expect(response?.headers.get("location")).toBe("/");
      expect(response?.headers.get("set-cookie")).toContain("__Host-auxqent_session=");
      expect(DB.batch).toHaveBeenCalledOnce();
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(requestPolicies).toHaveLength(4);
      expect(requestPolicies.every((policy) => policy.redirect === "error" && policy.cache === "no-store")).toBe(true);
      expect(tokenExchangeBodies).toHaveLength(1);
      expect(tokenExchangeBodies[0]).toMatchObject({
        code_verifier: verifier,
        redirect_uri: "https://office.example.test/auth/callback",
      });
      expect(prepared.some((entry) => entry.sql.includes("INSERT INTO auth_sessions"))).toBe(true);
      expect(prepared.every((entry) => !entry.sql.toLowerCase().includes("access_token"))).toBe(true);
      expect(JSON.stringify(prepared).includes("mock-provider-token")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects a callback with an invalid signed state before contacting GitHub", async () => {
    const env = loginEnv();
    const request = new Request("https://office.example.test/auth/callback?code=one-time-code&state=returned-state", {
      headers: {
        "cf-connecting-ip": "203.0.113.10",
        cookie: "__Host-auxqent_oauth=malformed",
      },
    });
    const response = await handleGitHubAuthRoute(request, env);
    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toContain("auth_error=invalid_state");
    expect(response?.headers.get("set-cookie")).toContain("Max-Age=0");
  });  it("rejects oversized OAuth callback state and cookie inputs before verification", async () => {
    const env = loginEnv();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const oversizedState = await handleGitHubAuthRoute(
        new Request(`https://office.example.test/auth/callback?code=code&state=${"s".repeat(129)}`, {
          headers: { "cf-connecting-ip": "203.0.113.10", cookie: "__Host-auxqent_oauth=short" },
        }),
        env,
      );
      expect(oversizedState?.headers.get("location")).toContain("auth_error=invalid_callback");
      const oversizedCookie = await handleGitHubAuthRoute(
        new Request("https://office.example.test/auth/callback?code=code&state=valid", {
          headers: { "cf-connecting-ip": "203.0.113.10", cookie: `__Host-auxqent_oauth=${"x".repeat(4097)}` },
        }),
        env,
      );
      expect(oversizedCookie?.headers.get("location")).toContain("auth_error=invalid_callback");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });




  it("rejects a malformed signed-state payload without throwing", async () => {
    const env = loginEnv();
    const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const request = new Request(
      `https://office.example.test/auth/callback?code=one-time-code&state=${state}`,
      {
        headers: {
          "cf-connecting-ip": "203.0.113.10",
          cookie: "__Host-auxqent_oauth=%%%invalid-payload%%%.AA",
        },
      },
    );
    await expect(handleGitHubAuthRoute(request, env)).resolves.toMatchObject({
      status: 302,
    });
    const response = await handleGitHubAuthRoute(request, env);
    expect(response?.headers.get("location")).toContain("auth_error=invalid_state");
  });

  it("rejects an expired OAuth state before contacting GitHub", async () => {
    const secret = "test-state-signing-key-with-at-least-32-bytes";
    const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const env = loginEnv();
    const oauthCookie = await signedOAuthCookie(state, verifier, Date.now() - 11 * 60_000, secret);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const response = await handleGitHubAuthRoute(
        new Request(`https://office.example.test/auth/callback?code=one-time-code&state=${state}`, {
          headers: { "cf-connecting-ip": "203.0.113.10", cookie: oauthCookie },
        }),
        env,
      );
      expect(response?.headers.get("location")).toContain("auth_error=invalid_state");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects a state mismatch before contacting GitHub", async () => {
    const secret = "test-state-signing-key-with-at-least-32-bytes";
    const expectedState = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const returnedState = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const env = loginEnv();
    const oauthCookie = await signedOAuthCookie(expectedState, verifier, Date.now(), secret);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const response = await handleGitHubAuthRoute(
        new Request(`https://office.example.test/auth/callback?code=one-time-code&state=${returnedState}`, {
          headers: { "cf-connecting-ip": "203.0.113.10", cookie: oauthCookie },
        }),
        env,
      );
      expect(response?.headers.get("location")).toContain("auth_error=invalid_state");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fails closed when GitHub rejects the one-time authorization code", async () => {
    const secret = "test-state-signing-key-with-at-least-32-bytes";
    const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const env = loginEnv();
    const oauthCookie = await signedOAuthCookie(state, verifier, Date.now(), secret);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: "bad_verification_code" }), { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const response = await handleGitHubAuthRoute(
        new Request(`https://office.example.test/auth/callback?code=replayed-code&state=${state}`, {
          headers: { "cf-connecting-ip": "203.0.113.10", cookie: oauthCookie },
        }),
        env,
      );
      expect(response?.headers.get("location")).toContain("auth_error=sign_in_failed");
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("denies a GitHub account without active organization membership", async () => {
    const secret = "test-state-signing-key-with-at-least-32-bytes";
    const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const env = loginEnv() as unknown as ReturnType<typeof database> & Env;
    const oauthCookie = await signedOAuthCookie(state, verifier, Date.now(), secret);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://github.com/login/oauth/access_token") return new Response(JSON.stringify({ access_token: "temporary-token" }));
      if (url === "https://api.github.com/user") return new Response(JSON.stringify({ id: 12345, login: "non-member" }));
      if (url === "https://api.github.com/user/emails") return new Response(JSON.stringify([{ email: "member@example.test", primary: true, verified: true }]));
      if (url.endsWith("/user/memberships/orgs/XuQ-Official-Organization")) return new Response(JSON.stringify({ state: "pending" }));
      throw new Error("Unexpected GitHub request");
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const response = await handleGitHubAuthRoute(
        new Request(`https://office.example.test/auth/callback?code=one-time-code&state=${state}`, {
          headers: { "cf-connecting-ip": "203.0.113.10", cookie: oauthCookie },
        }),
        env,
      );
      expect(response?.headers.get("location")).toContain("auth_error=sign_in_failed");
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(env.prepare).not.toHaveBeenCalledWith(expect.stringContaining("INSERT INTO auth_sessions"));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("denies a GitHub account without a verified primary email", async () => {
    const secret = "test-state-signing-key-with-at-least-32-bytes";
    const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const env = loginEnv() as unknown as ReturnType<typeof database> & Env;
    const oauthCookie = await signedOAuthCookie(state, verifier, Date.now(), secret);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://github.com/login/oauth/access_token") return new Response(JSON.stringify({ access_token: "temporary-token" }));
      if (url === "https://api.github.com/user") return new Response(JSON.stringify({ id: 12345, login: "no-verified-email" }));
      if (url === "https://api.github.com/user/emails") return new Response(JSON.stringify([{ email: "member@example.test", primary: true, verified: false }]));
      throw new Error("Unexpected GitHub request");
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const response = await handleGitHubAuthRoute(
        new Request(`https://office.example.test/auth/callback?code=one-time-code&state=${state}`, {
          headers: { "cf-connecting-ip": "203.0.113.10", cookie: oauthCookie },
        }),
        env,
      );
      expect(response?.headers.get("location")).toContain("auth_error=sign_in_failed");
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(env.prepare).not.toHaveBeenCalledWith(expect.stringContaining("INSERT INTO auth_sessions"));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fails closed when the request has no trusted client IP", async () => {
    const response = await handleGitHubAuthRoute(
      new Request("https://office.example.test/auth/login"),
      loginEnv(),
    );
    expect(response?.status).toBe(429);
  });

  it("rejects login initiation after the fixed-window request limit", async () => {
    const response = await handleGitHubAuthRoute(
      new Request("https://office.example.test/auth/login", {
        headers: { "cf-connecting-ip": "203.0.113.10" },
      }),
      loginEnv({ requestCount: 11 }),
    );
    expect(response?.status).toBe(429);
  });
});


describe("provider-independent session and logout routes", () => {
  it("reports no GitHub session without requiring GitHub OAuth configuration", async () => {
    const env = database(null);
    const response = await handleGitHubAuthRoute(
      new Request("https://office.example.test/auth/session"),
      env,
    );
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toEqual({ authenticated: false, canBootstrap: false });
    expect(env.prepare).not.toHaveBeenCalled();
  });


  it("allows bootstrap only for the pinned owner identity", async () => {
    const raw = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const env = database({
      githubUserId: "98765",
      githubLogin: "workspace-owner",
      email: "owner@example.test",
      displayName: "Workspace Owner",
      lastSeenAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      revokedAt: null,
    }) as unknown as Env & { OWNER_EMAIL: string; OWNER_GITHUB_ID: string };
    env.OWNER_EMAIL = "owner@example.test";
    env.OWNER_GITHUB_ID = "98765";
    const response = await handleGitHubAuthRoute(
      new Request("https://office.example.test/auth/session", {
        headers: { cookie: await sessionCookie(raw) },
      }),
      env,
    );
    await expect(response?.json()).resolves.toMatchObject({
      authenticated: true,
      canBootstrap: true,
      user: { login: "workspace-owner" },
    });
  });

  it("does not grant bootstrap to a different GitHub numeric identity", async () => {
    const raw = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const env = database({
      githubUserId: "98766",
      githubLogin: "other-user",
      email: "owner@example.test",
      displayName: "Other User",
      lastSeenAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      revokedAt: null,
    }) as unknown as Env & { OWNER_EMAIL: string; OWNER_GITHUB_ID: string };
    env.OWNER_EMAIL = "owner@example.test";
    env.OWNER_GITHUB_ID = "98765";
    const response = await handleGitHubAuthRoute(
      new Request("https://office.example.test/auth/session", {
        headers: { cookie: await sessionCookie(raw) },
      }),
      env,
    );
    await expect(response?.json()).resolves.toMatchObject({
      authenticated: true,
      canBootstrap: false,
    });
  });

  it("clears a stale session cookie when OAuth configuration is unavailable", async () => {
    const env = database(null) as unknown as Env & { APP_ORIGIN: string };
    env.APP_ORIGIN = "https://office.example.test";
    const response = await handleGitHubAuthRoute(
      new Request("https://office.example.test/auth/logout", {
        method: "POST",
        headers: { origin: "https://office.example.test" },
      }),
      env,
    );
    expect(response?.status).toBe(303);
    expect(response?.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(env.DB.prepare).not.toHaveBeenCalled();
  });

  it("revokes a real session and writes a minimized logout audit event", async () => {
    const raw = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const prepared: Array<{ sql: string; values: unknown[] }> = [];
    const DB = {
      prepare(sql: string) {
        const entry = { sql, values: [] as unknown[] };
        prepared.push(entry);
        const statement = {
          bind(...values: unknown[]) { entry.values = values; return statement; },
        };
        return statement;
      },
      batch: vi.fn(async () => ({ success: true })),
    };
    const env = {
      DB,
      APP_ORIGIN: "https://office.example.test",
      OAUTH_STATE_SIGNING_KEY: "test-state-signing-key-with-at-least-32-bytes",
    } as never;
    const response = await handleGitHubAuthRoute(
      new Request("https://office.example.test/auth/logout", {
        method: "POST",
        headers: {
          origin: "https://office.example.test",
          cookie: await sessionCookie(raw),
          "cf-connecting-ip": "203.0.113.10",
          "user-agent": "test-agent",
        },
      }),
      env,
    );
    expect(response?.status).toBe(303);
    expect(response?.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(DB.batch).toHaveBeenCalledOnce();
    expect(prepared.some((entry) => entry.sql.includes("INSERT INTO auth_audit_log") && entry.sql.includes("'logout'"))).toBe(true);
    expect(prepared.some((entry) => entry.sql.includes("UPDATE auth_sessions SET revoked_at"))).toBe(true);
    expect(JSON.stringify(prepared).includes(raw)).toBe(false);
  });

  it("rejects cross-origin logout", async () => {
    const env = database(null) as unknown as Env & { APP_ORIGIN: string };
    env.APP_ORIGIN = "https://office.example.test";
    const response = await handleGitHubAuthRoute(
      new Request("https://office.example.test/auth/logout", {
        method: "POST",
        headers: { origin: "https://attacker.example.test" },
      }),
      env,
    );
    expect(response?.status).toBe(403);
    expect(env.DB.prepare).not.toHaveBeenCalled();
  });
});

describe("GitHub workspace admission", () => {
  const invitedIdentity: GitHubIdentity = {
    email: "invited@example.test",
    displayName: "Invited Member",
    githubUserId: "98765",
    githubLogin: "invited-member",
  };

  it("limits D1 admission to active memberships and unexpired pending invitations", async () => {
    let capturedSql = "";
    let capturedValues: unknown[] = [];
    const DB = {
      prepare(sql: string) {
        capturedSql = sql;
        const statement = {
          bind(...values: unknown[]) { capturedValues = values; return statement; },
          first: async () => ({ allowed: 1 }),
        };
        return statement;
      },
    };
    const env = { DB } as unknown as Env;
    await expect(hasWorkspaceAdmission(env, invitedIdentity)).resolves.toBe(true);
    expect(capturedSql).toContain("m.status = 'active'");
    expect(capturedSql).toContain("om.status = 'active'");
    expect(capturedSql).toContain("o.status = 'active'");
    expect(capturedSql).toContain("i.status = 'pending'");
    expect(capturedSql).toContain("i.expires_at > strftime");
    expect(capturedValues).toEqual(["invited@example.test", "invited@example.test"]);
  });

  it("admits an active D1 member", async () => {
    const env = database({ allowed: 1 });
    await expect(hasWorkspaceAdmission(env, invitedIdentity)).resolves.toBe(true);
  });

  it("admits an email with a pending organization invitation", async () => {
    const env = database({ allowed: 1 });
    await expect(hasWorkspaceAdmission(env, invitedIdentity)).resolves.toBe(true);
  });

  it("admits the owner only when both verified email and immutable GitHub ID match", async () => {
    const env = database(null) as unknown as { DB: { prepare: ReturnType<typeof vi.fn> }; OWNER_EMAIL: string; OWNER_GITHUB_ID: string };
    env.OWNER_EMAIL = "owner@example.test";
    env.OWNER_GITHUB_ID = "12345";
    const owner = { ...invitedIdentity, email: "owner@example.test", githubUserId: "12345" };
    await expect(hasWorkspaceAdmission(env as never, owner)).resolves.toBe(true);
    expect(env.DB.prepare).not.toHaveBeenCalled();
  });

  it("rejects identities without an active member, pending invitation, or exact owner match", async () => {
    const env = database(null);
    await expect(hasWorkspaceAdmission(env, invitedIdentity)).resolves.toBe(false);
  });

  it("does not admit a matching owner email with a different GitHub ID", async () => {
    const env = database(null) as unknown as { OWNER_EMAIL: string; OWNER_GITHUB_ID: string };
    env.OWNER_EMAIL = "owner@example.test";
    env.OWNER_GITHUB_ID = "12345";
    const impostor = { ...invitedIdentity, email: "owner@example.test", githubUserId: "99999" };
    await expect(hasWorkspaceAdmission(env as never, impostor)).resolves.toBe(false);
  });
});

describe("GitHub session validation", () => {
  it("does not query D1 when the session cookie is absent", async () => {
    const env = database(null);
    const identity = await readGitHubSession(new Request("https://office.example.test/"), env);
    expect(identity).toBeNull();
    expect((env as unknown as { prepare: ReturnType<typeof vi.fn> }).prepare).not.toHaveBeenCalled();
  });

  it("rejects a revoked or expired session", async () => {
    const raw = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const now = new Date().toISOString();
    const env = database({
      githubUserId: "12345",
      githubLogin: "owner",
      email: "owner@example.test",
      displayName: "Workspace Owner",
      lastSeenAt: now,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      revokedAt: null,
    });
    const request = new Request("https://office.example.test/", { headers: { cookie: await sessionCookie(raw) } });
    expect(await readGitHubSession(request, env)).toBeNull();
  });

  it("rejects a session timestamp that is implausibly in the future", async () => {
    const raw = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const env = database({
      githubUserId: "12345",
      githubLogin: "owner",
      email: "owner@example.test",
      displayName: "Workspace Owner",
      lastSeenAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
      revokedAt: null,
    });
    const request = new Request("https://office.example.test/", { headers: { cookie: await sessionCookie(raw) } });
    expect(await readGitHubSession(request, env)).toBeNull();
  });

  it("rejects idle sessions even when absolute expiry remains valid", async () => {
    const raw = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const env = database({
      githubUserId: "12345",
      githubLogin: "owner",
      email: "owner@example.test",
      displayName: "Workspace Owner",
      lastSeenAt: new Date(Date.now() - 61 * 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      revokedAt: null,
    });
    const request = new Request("https://office.example.test/", { headers: { cookie: await sessionCookie(raw) } });
    expect(await readGitHubSession(request, env)).toBeNull();
  });

  it("returns only the server-validated identity for a live session", async () => {
    const raw = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const env = database({
      githubUserId: "12345",
      githubLogin: "owner",
      email: "owner@example.test",
      displayName: "Workspace Owner",
      lastSeenAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      revokedAt: null,
    });
    const request = new Request("https://office.example.test/", { headers: { cookie: await sessionCookie(raw) } });
    await expect(readGitHubSession(request, env)).resolves.toEqual({
      githubUserId: "12345",
      githubLogin: "owner",
      email: "owner@example.test",
      displayName: "Workspace Owner",
    });
  });
});
