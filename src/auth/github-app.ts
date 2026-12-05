import type { Env } from "../types";

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function pemToBytes(pem: string): Uint8Array {
  const body = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  if (!body || body.length > 16_384) throw new Error("GITHUB_APP_PRIVATE_KEY_INVALID");
  const binary = atob(body);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function appConfigReady(env: Env): boolean {
  return Boolean(
    env.GITHUB_APP_ID &&
    /^\d+$/.test(env.GITHUB_APP_ID) &&
    env.GITHUB_APP_INSTALLATION_ID &&
    /^\d+$/.test(env.GITHUB_APP_INSTALLATION_ID) &&
    env.GITHUB_APP_PRIVATE_KEY?.includes("BEGIN PRIVATE KEY"),
  );
}

async function createAppJwt(env: Env): Promise<string> {
  if (!appConfigReady(env)) throw new Error("GITHUB_APP_NOT_CONFIGURED");
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const payload = base64url(encoder.encode(JSON.stringify({
    iat: now - 60,
    exp: now + 8 * 60,
    iss: env.GITHUB_APP_ID,
  })));
  const unsigned = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToBytes(env.GITHUB_APP_PRIVATE_KEY!),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(unsigned));
  return `${unsigned}.${base64url(new Uint8Array(signature))}`;
}

async function createInstallationToken(env: Env): Promise<string> {
  const appJwt = await createAppJwt(env);
  const response = await fetch(
    `https://api.github.com/app/installations/${env.GITHUB_APP_INSTALLATION_ID}/access_tokens`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${appJwt}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "auxqent-ai-office",
      },
      body: JSON.stringify({}),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    },
  );
  if (!response.ok) throw new Error("GITHUB_APP_TOKEN_REJECTED");
  const result = await response.json() as { token?: string; expires_at?: string };
  if (!result.token || !result.expires_at || Date.parse(result.expires_at) <= Date.now()) {
    throw new Error("GITHUB_APP_TOKEN_INVALID");
  }
  return result.token;
}

/**
 * Verifies the user's current organization membership and owner role.
 * Any configuration, network, permission, or API failure throws so callers
 * can fail closed. No installation token is persisted or returned.
 */
export async function isCurrentGitHubOrganizationOwner(
  env: Env,
  identity: { githubUserId: string; githubLogin: string },
): Promise<boolean> {
  const token = await createInstallationToken(env);
  const response = await fetch(
    `https://api.github.com/orgs/${encodeURIComponent(env.GITHUB_ORG || "")}/memberships/${encodeURIComponent(identity.githubLogin)}`,
    {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "auxqent-ai-office",
      },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    },
  );
  if (response.status === 404) return false;
  if (!response.ok) throw new Error("GITHUB_MEMBERSHIP_LOOKUP_FAILED");
  const membership = await response.json() as {
    state?: string;
    role?: string;
    user?: { id?: number };
  };
  return membership.state === "active" &&
    membership.role === "admin" &&
    Number.isSafeInteger(membership.user?.id) &&
    String(membership.user?.id) === identity.githubUserId;
}
