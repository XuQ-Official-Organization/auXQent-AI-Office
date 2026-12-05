import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { readGitHubSession } from "../src/auth/github";
import { AuthError, requireMember, verifyAccessIdentity } from "../src/auth";

vi.mock("jose", () => ({
  createRemoteJWKSet: vi.fn(() => ({})),
  jwtVerify: vi.fn(),
}));
vi.mock("../src/auth/github", () => ({
  readGitHubSession: vi.fn(),
}));

const githubIdentity = {
  githubUserId: "98765",
  githubLogin: "workspace-owner",
  email: "owner@example.test",
  displayName: "Workspace Owner",
};

function githubEnv() {
  return {
    DB: {},
    GITHUB_CLIENT_ID: "client-id",
    GITHUB_CLIENT_SECRET: "client-secret",
    GITHUB_ORG: "XuQ-Official-Organization",
    OAUTH_STATE_SIGNING_KEY: "test-state-signing-key-with-at-least-32-bytes",
    APP_ORIGIN: "https://office.example.test",
  } as unknown as Env;
}

describe("authentication provider dispatcher", () => {
  beforeEach(() => vi.clearAllMocks());

  it("fails closed when neither provider is configured", async () => {
    await expect(
      verifyAccessIdentity(new Request("https://office.example.test/api/me"), { DB: {} } as unknown as Env),
    ).rejects.toMatchObject({ code: "AUTH_NOT_CONFIGURED" });
    expect(readGitHubSession).not.toHaveBeenCalled();
  });

  it("accepts a validated GitHub session when Access is not configured", async () => {
    vi.mocked(readGitHubSession).mockResolvedValue(githubIdentity);
    const identity = await verifyAccessIdentity(
      new Request("https://office.example.test/api/me", { headers: { cookie: "__Host-auxqent_session=opaque" } }),
      githubEnv(),
    );
    expect(identity).toMatchObject({ ...githubIdentity, provider: "github" });
  });

  it("requires a session when GitHub is configured but no session exists", async () => {
    vi.mocked(readGitHubSession).mockResolvedValue(null);
    await expect(
      verifyAccessIdentity(new Request("https://office.example.test/api/me"), githubEnv()),
    ).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
  });

  it("keeps an invalid Access JWT from falling back to a valid GitHub session", async () => {
    vi.mocked(readGitHubSession).mockResolvedValue(githubIdentity);
    vi.mocked(jwtVerify).mockRejectedValue(new Error("invalid JWT"));
    const env = {
      ...githubEnv(),
      ACCESS_TEAM_DOMAIN: "xuq.cloudflareaccess.com",
      ACCESS_AUD: "expected-audience",
    };
    await expect(
      verifyAccessIdentity(
        new Request("https://office.example.test/api/me", {
          headers: { "cf-access-jwt-assertion": "invalid-access-token" },
        }),
        env,
      ),
    ).rejects.toMatchObject({ code: "AUTH_INVALID" });
    expect(readGitHubSession).not.toHaveBeenCalled();
    expect(createRemoteJWKSet).toHaveBeenCalledOnce();
  });

  it("continues to accept a valid Cloudflare Access identity", async () => {
    vi.mocked(jwtVerify).mockResolvedValue({
      payload: { email: "owner@example.test", name: "Workspace Owner" },
      protectedHeader: { alg: "RS256" },
    } as never);
    const env = {
      ...githubEnv(),
      ACCESS_TEAM_DOMAIN: "xuq.cloudflareaccess.com",
      ACCESS_AUD: "expected-audience",
    };
    const identity = await verifyAccessIdentity(
      new Request("https://office.example.test/api/me", {
        headers: { "cf-access-jwt-assertion": "valid-access-token" },
      }),
      env,
    );
    expect(identity).toEqual({
      email: "owner@example.test",
      displayName: "Workspace Owner",
      provider: "cloudflare_access",
    });
    expect(readGitHubSession).not.toHaveBeenCalled();
  });
});


describe("D1 membership authorization after identity authentication", () => {
  beforeEach(() => vi.clearAllMocks());

  function membershipEnv(rows: unknown[]) {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const DB = {
      prepare(sql: string) {
        const entry = { sql, values: [] as unknown[] };
        calls.push(entry);
        const statement = {
          bind(...values: unknown[]) { entry.values = values; return statement; },
          all: async () => ({ results: rows }),
        };
        return statement;
      },
    };
    return { env: { ...githubEnv(), DB } as Env, calls };
  }

  const member = {
    id: "member-1",
    email: "owner@example.test",
    displayName: "Workspace Owner",
    organizationId: "org-1",
    organizationName: "XûQ",
    role: "owner" as const,
  };

  it("loads the active D1 role instead of trusting identity claims", async () => {
    vi.mocked(readGitHubSession).mockResolvedValue(githubIdentity);
    const { env, calls } = membershipEnv([member]);
    await expect(requireMember(new Request("https://office.example.test/api/me"), env)).resolves.toEqual(member);
    expect(calls[0]?.sql).toContain("m.status = 'active'");
    expect(calls[0]?.sql).toContain("om.status = 'active'");
    expect(calls[0]?.sql).toContain("o.status = 'active'");
    expect(calls[0]?.values).toEqual(["owner@example.test"]);
  });

  it("rejects identities without an active D1 membership", async () => {
    vi.mocked(readGitHubSession).mockResolvedValue(githubIdentity);
    const { env } = membershipEnv([]);
    await expect(requireMember(new Request("https://office.example.test/api/me"), env))
      .rejects.toMatchObject({ code: "MEMBERSHIP_REQUIRED" });
  });

  it("requires explicit organization selection when multiple memberships exist", async () => {
    vi.mocked(readGitHubSession).mockResolvedValue(githubIdentity);
    const second = { ...member, id: "member-2", organizationId: "org-2", organizationName: "Second Org", role: "viewer" as const };
    const { env } = membershipEnv([member, second]);
    await expect(requireMember(new Request("https://office.example.test/api/me"), env))
      .rejects.toMatchObject({ code: "ORGANIZATION_SELECTION_REQUIRED" });
  });

  it("scopes membership lookup to the requested organization", async () => {
    vi.mocked(readGitHubSession).mockResolvedValue(githubIdentity);
    const { env, calls } = membershipEnv([member]);
    await expect(requireMember(
      new Request("https://office.example.test/api/me", { headers: { "x-organization-id": "org-1" } }),
      env,
    )).resolves.toEqual(member);
    expect(calls[0]?.values).toEqual(["owner@example.test", "org-1"]);
  });
});
