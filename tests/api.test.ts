import { beforeEach, describe, expect, it, vi } from "vitest";

const authState = vi.hoisted(() => ({
  member: {
    id: "member-1",
    email: "owner@example.test",
    displayName: "Workspace Owner",
    organizationId: "org-1",
    organizationName: "XûQ Nexus",
    role: "owner" as const,
  },
}));

vi.mock("../src/auth", () => ({
  requireMember: vi.fn(async () => authState.member),
  verifyAccessIdentity: vi.fn(),
  AuthError: class AuthError extends Error {
    code = "AUTH_INVALID";
  },
}));

import worker from "../src/index";

const env = {
  APP_ORIGIN: "https://nexus.example.test",
} as never;

const context = {
  waitUntil() {},
  passThroughOnException() {},
} as never;

describe("HTTP API boundary", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the authenticated member and active tenant", async () => {
    const response = await worker.fetch(
      new Request("https://nexus.example.test/api/me"),
      env,
      context,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { member: typeof authState.member };
    expect(body.member.id).toBe("member-1");
    expect(body.member.organizationId).toBe("org-1");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("rejects cross-origin organization mutations before database access", async () => {
    const response = await worker.fetch(
      new Request("https://nexus.example.test/api/organization", {
        method: "PATCH",
        headers: {
          origin: "https://attacker.example",
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "Changed Workspace", expectedRevision: 1 }),
      }),
      env,
      context,
    );
    expect(response.status).toBe(403);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("ORIGIN_REJECTED");
  });

  it("does not expose an authenticated tenant endpoint without a member session", async () => {
    const { requireMember } = await import("../src/auth");
    vi.mocked(requireMember).mockRejectedValueOnce(new Error("no session"));
    const response = await worker.fetch(
      new Request("https://nexus.example.test/api/me"),
      env,
      context,
    );
    expect(response.status).toBe(503);
  });
});
