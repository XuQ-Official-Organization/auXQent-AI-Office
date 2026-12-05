import { describe, expect, it, vi } from "vitest";
import { readGitHubSession } from "../src/auth/github";

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sessionCookie(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  const hash = base64url(new Uint8Array(digest));
  return `__Host-auxqent_session=${value}`;
}

function database(row: unknown) {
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
  return { DB: { prepare }, first, run, prepare } as never;
}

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
