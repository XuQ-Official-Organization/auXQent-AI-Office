import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { readGitHubSession } from "../src/auth/github";
import { verifyAccessIdentity } from "../src/auth";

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
