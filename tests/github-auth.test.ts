import { describe, expect, it, vi } from "vitest";
import { hasWorkspaceAdmission, readGitHubSession, type GitHubIdentity } from "../src/auth/github";

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sessionCookie(value: string): Promise<string> {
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


describe("GitHub workspace admission", () => {
  const invitedIdentity: GitHubIdentity = {
    email: "invited@example.test",
    displayName: "Invited Member",
    githubUserId: "98765",
    githubLogin: "invited-member",
  };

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
