import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import { isCurrentGitHubOrganizationOwner } from "../src/auth/github-app";

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function appEnv(): Promise<Env> {
  const pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const pemBody = toBase64(der).match(/.{1,64}/g)?.join("\n") || "";
  return {
    DB: {} as D1Database,
    ASSETS: {} as Fetcher,
    GITHUB_ORG: "XuQ-Official-Organization",
    GITHUB_APP_ID: "12345",
    GITHUB_APP_INSTALLATION_ID: "67890",
    GITHUB_APP_PRIVATE_KEY: `-----BEGIN PRIVATE KEY-----\n${pemBody}\n-----END PRIVATE KEY-----`,
  };
}

describe("live GitHub organization owner verification", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("accepts an active admin membership for the matching immutable GitHub user ID", async () => {
    const env = await appEnv();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: "installation-token", expires_at: new Date(Date.now() + 60_000).toISOString() }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ state: "active", role: "admin", user: { id: 98765 } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(isCurrentGitHubOrganizationOwner(env, {
      githubUserId: "98765",
      githubLogin: "current-owner",
    })).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: "POST", cache: "no-store", redirect: "error" });
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/orgs/XuQ-Official-Organization/memberships/current-owner");
  });

  it("rejects ordinary members and mismatched user IDs", async () => {
    const env = await appEnv();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: "installation-token", expires_at: new Date(Date.now() + 60_000).toISOString() }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ state: "active", role: "member", user: { id: 98765 } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(isCurrentGitHubOrganizationOwner(env, {
      githubUserId: "98765",
      githubLogin: "ordinary-member",
    })).resolves.toBe(false);
  });

  it("rejects an admin membership when the immutable GitHub user ID does not match", async () => {
    const env = await appEnv();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: "installation-token", expires_at: new Date(Date.now() + 60_000).toISOString() }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ state: "active", role: "admin", user: { id: 54321 } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(isCurrentGitHubOrganizationOwner(env, {
      githubUserId: "98765",
      githubLogin: "renamed-or-reassigned-login",
    })).resolves.toBe(false);
  });

  it("treats a GitHub 404 as no current organization membership", async () => {
    const env = await appEnv();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: "installation-token", expires_at: new Date(Date.now() + 60_000).toISOString() }), { status: 201 }))
      .mockResolvedValueOnce(new Response("not found", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(isCurrentGitHubOrganizationOwner(env, {
      githubUserId: "98765",
      githubLogin: "removed-member",
    })).resolves.toBe(false);
  });

  it("fails closed when GitHub cannot verify membership", async () => {
    const env = await appEnv();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: "installation-token", expires_at: new Date(Date.now() + 60_000).toISOString() }), { status: 201 }))
      .mockResolvedValueOnce(new Response("forbidden", { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(isCurrentGitHubOrganizationOwner(env, {
      githubUserId: "98765",
      githubLogin: "owner",
    })).rejects.toThrow("GITHUB_MEMBERSHIP_LOOKUP_FAILED");
  });
});
