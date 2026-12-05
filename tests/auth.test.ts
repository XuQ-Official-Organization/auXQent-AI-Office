import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import { readGitHubSession } from "../src/auth/github";
import { isCurrentGitHubOrganizationOwner } from "../src/auth/github-app";
import { AuthError, requireMember, verifyAccessIdentity } from "../src/auth";

vi.mock("../src/auth/github", () => ({ readGitHubSession: vi.fn() }));
vi.mock("../src/auth/github-app", () => ({ isCurrentGitHubOrganizationOwner: vi.fn() }));

const githubIdentity = {
  githubUserId: "98765",
  githubLogin: "workspace-owner",
  email: "owner@example.test",
  displayName: "Workspace Owner",
};

function githubEnv(DB: unknown = {}) {
  return {
    DB,
    GITHUB_CLIENT_ID: "client-id",
    GITHUB_CLIENT_SECRET: "client-secret",
    GITHUB_ORG: "XuQ-Official-Organization",
    OAUTH_STATE_SIGNING_KEY: "test-state-signing-key-with-at-least-32-bytes",
    APP_ORIGIN: "https://office.example.test",
    GITHUB_APP_ID: "12345",
    GITHUB_APP_INSTALLATION_ID: "67890",
    GITHUB_APP_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\\ntest\\n-----END PRIVATE KEY-----",
  } as unknown as Env;
}

describe("dynamic GitHub organization owner authentication", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isCurrentGitHubOrganizationOwner).mockResolvedValue(true);
  });

  it("fails closed when GitHub OAuth is not configured", async () => {
    await expect(verifyAccessIdentity(
      new Request("https://office.example.test/api/me"),
      { DB: {} } as unknown as Env,
    )).rejects.toMatchObject({ code: "AUTH_NOT_CONFIGURED" });
    expect(readGitHubSession).not.toHaveBeenCalled();
  });

  it("accepts a session only after live GitHub owner verification", async () => {
    vi.mocked(readGitHubSession).mockResolvedValue(githubIdentity);
    const identity = await verifyAccessIdentity(
      new Request("https://office.example.test/api/me", { headers: { cookie: "__Host-auxqent_session=opaque" } }),
      githubEnv(),
    );
    expect(identity).toMatchObject({ ...githubIdentity, provider: "github" });
    expect(isCurrentGitHubOrganizationOwner).toHaveBeenCalledWith(expect.anything(), githubIdentity);
  });

  it("rejects a missing GitHub session", async () => {
    vi.mocked(readGitHubSession).mockResolvedValue(null);
    await expect(verifyAccessIdentity(
      new Request("https://office.example.test/api/me"), githubEnv(),
    )).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
  });

  it("does not allow a Cloudflare Access assertion to bypass GitHub owner verification", async () => {
    vi.mocked(readGitHubSession).mockResolvedValue(null);
    await expect(verifyAccessIdentity(
      new Request("https://office.example.test/api/me", {
        headers: { "cf-access-jwt-assertion": "valid-access-token" },
      }),
      githubEnv(),
    )).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
  });

  it("revokes the local owner role when GitHub reports the user is no longer an owner", async () => {
    vi.mocked(readGitHubSession).mockResolvedValue(githubIdentity);
    vi.mocked(isCurrentGitHubOrganizationOwner).mockResolvedValue(false);
    const run = vi.fn(async () => ({ meta: { changes: 1 } }));
    const prepare = vi.fn((sql: string) => ({
      bind: vi.fn(() => ({ run })),
    }));
    await expect(verifyAccessIdentity(
      new Request("https://office.example.test/api/me"), githubEnv({ prepare }),
    )).rejects.toMatchObject({ code: "OWNER_REQUIRED" });
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining("SET role = 'viewer'"));
    expect(run).toHaveBeenCalledOnce();
  });

  it("fails closed when the live GitHub owner check is unavailable", async () => {
    vi.mocked(readGitHubSession).mockResolvedValue(githubIdentity);
    vi.mocked(isCurrentGitHubOrganizationOwner).mockRejectedValue(new Error("API unavailable"));
    await expect(verifyAccessIdentity(
      new Request("https://office.example.test/api/me"), githubEnv(),
    )).rejects.toMatchObject({ code: "OWNER_VERIFICATION_UNAVAILABLE" });
  });
});

describe("owner role synchronization and tenant membership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(readGitHubSession).mockResolvedValue(githubIdentity);
    vi.mocked(isCurrentGitHubOrganizationOwner).mockResolvedValue(true);
  });

  const ownerMembership = {
    id: "member-1",
    email: "owner@example.test",
    displayName: "Workspace Owner",
    organizationId: "org-1",
    organizationName: "XûQ Nexus",
    role: "owner" as const,
  };

  function membershipEnv(rows: unknown[], existingMember: { id: string; status: string } | null = { id: "member-1", status: "active" }) {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    let createdMember: { id: string; status: string } | null = null;
    const DB = {
      prepare(sql: string) {
        const entry = { sql, values: [] as unknown[] };
        calls.push(entry);
        const statement = {
          bind(...values: unknown[]) { entry.values = values; return statement; },
          first: async () => sql.includes("SELECT id, status FROM members") ? (existingMember || createdMember) : null,
          all: async () => ({ results: rows }),
          run: async () => {
            if (sql.includes("INSERT INTO members")) createdMember = { id: String(entry.values[0]), status: "active" };
            return { meta: { changes: 1 } };
          },
        };
        return statement;
      },
    };
    return { env: githubEnv(DB), calls };
  }

  it("loads an owner membership only after current GitHub owner verification", async () => {
    const { env, calls } = membershipEnv([ownerMembership]);
    await expect(requireMember(new Request("https://office.example.test/api/me"), env)).resolves.toEqual(ownerMembership);
    expect(calls.some((call) => call.sql.includes("INSERT INTO organization_members"))).toBe(true);
    const query = calls.find((call) => call.sql.includes("SELECT m.id, m.email"));
    expect(query?.sql).toContain("om.role = 'owner'");
    expect(query?.sql).toContain("om.status = 'active'");
  });

  it("automatically provisions a newly promoted GitHub owner in the XûQ Nexus workspace only", async () => {
    const { env, calls } = membershipEnv([ownerMembership], null);
    await expect(requireMember(new Request("https://office.example.test/api/me"), env)).resolves.toEqual(ownerMembership);
    expect(calls.some((call) => call.sql.includes("INSERT INTO members"))).toBe(true);
    expect(calls.some((call) => call.sql.includes("INSERT INTO organization_members") && call.sql.includes("slug = 'xuq-nexus'"))).toBe(true);
  });

  it("keeps a locally suspended account suspended", async () => {
    const { env } = membershipEnv([ownerMembership], { id: "member-1", status: "suspended" });
    await expect(requireMember(new Request("https://office.example.test/api/me"), env))
      .rejects.toMatchObject({ code: "MEMBER_SUSPENDED" });
  });

  it("requires explicit organization selection when the owner has multiple active workspaces", async () => {
    const second = { ...ownerMembership, organizationId: "org-2", organizationName: "Second Org" };
    const { env } = membershipEnv([ownerMembership, second]);
    await expect(requireMember(new Request("https://office.example.test/api/me"), env))
      .rejects.toMatchObject({ code: "ORGANIZATION_SELECTION_REQUIRED" });
  });

  it("scopes membership lookup to the requested organization", async () => {
    const { env, calls } = membershipEnv([ownerMembership]);
    await expect(requireMember(
      new Request("https://office.example.test/api/me", { headers: { "x-organization-id": "org-1" } }),
      env,
    )).resolves.toEqual(ownerMembership);
    const query = calls.find((call) => call.sql.includes("SELECT m.id, m.email"));
    expect(query?.values).toEqual(["owner@example.test", "org-1"]);
  });
});
