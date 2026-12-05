import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { readGitHubSession } from "./auth/github";
import { isCurrentGitHubOrganizationOwner } from "./auth/github-app";
import type { AuthenticatedMember, Env } from "./types";

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export interface AccessIdentity {
  email: string;
  displayName: string | null;
  githubUserId?: string;
  githubLogin?: string;
  provider: "cloudflare_access" | "github";
}

function getJwks(teamDomain: string) {
  const issuer = teamDomain.startsWith("https://") ? teamDomain : `https://${teamDomain}`;
  let jwks = jwksCache.get(issuer);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
    jwksCache.set(issuer, jwks);
  }
  return { issuer, jwks };
}

async function verifyCloudflareAccess(request: Request, env: Env): Promise<AccessIdentity> {
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) {
    throw new AuthError("AUTH_NOT_CONFIGURED", "Authentication is not configured.");
  }
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) throw new AuthError("AUTH_REQUIRED", "Sign-in is required.");
  const { issuer, jwks } = getJwks(env.ACCESS_TEAM_DOMAIN);
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, jwks, {
      issuer, audience: env.ACCESS_AUD, algorithms: ["RS256"],
    }));
  } catch {
    throw new AuthError("AUTH_INVALID", "The sign-in session could not be verified.");
  }
  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
  if (!email) throw new AuthError("AUTH_EMAIL_MISSING", "The verified identity has no email claim.");
  const displayName = typeof payload.name === "string" ? payload.name : null;
  return { email, displayName, provider: "cloudflare_access" };
}

export async function verifyAccessIdentity(request: Request, env: Env): Promise<AccessIdentity> {
  // A Cloudflare Access assertion alone cannot establish current GitHub organization ownership.
  // Do not let it bypass the dynamic owner check.
  const identity = await readGitHubSession(request, env).catch(() => {
    throw new AuthError("AUTH_SESSION_UNAVAILABLE", "The sign-in session could not be verified.");
  });
  if (!identity) {
    throw new AuthError("AUTH_REQUIRED", "A valid GitHub sign-in session is required.");
  }

  let isOwner: boolean;
  try {
    isOwner = await isCurrentGitHubOrganizationOwner(env, identity);
  } catch {
    throw new AuthError("OWNER_VERIFICATION_UNAVAILABLE", "Current organization ownership could not be verified.");
  }
  if (!isOwner) {
    try {
      await env.DB.prepare(`UPDATE organization_members
        SET role = 'viewer'
        WHERE role = 'owner'
          AND member_id IN (SELECT id FROM members WHERE lower(email) = lower(?) )`)
        .bind(identity.email).run();
    } catch {
      throw new AuthError("OWNER_REVOCATION_UNAVAILABLE", "Access could not be safely revalidated.");
    }
    throw new AuthError("OWNER_REQUIRED", "Only current GitHub organization owners may access this workspace.");
  }
  return { ...identity, provider: "github" };
}

export async function requireMember(request: Request, env: Env): Promise<AuthenticatedMember> {
  const identity = await verifyAccessIdentity(request, env);
  const requestedOrganizationId = request.headers.get("x-organization-id");

  const member = await env.DB.prepare(
    "SELECT id, status FROM members WHERE lower(email) = lower(?)"
  ).bind(identity.email).first<{ id: string; status: string }>();

  if (member?.status === "suspended") {
    throw new AuthError("MEMBER_SUSPENDED", "This workspace account is suspended.");
  }

  const memberId = member?.id || crypto.randomUUID();
  if (!member) {
    await env.DB.prepare(
      "INSERT INTO members (id, email, display_name, status) VALUES (?, ?, ?, 'active')"
    ).bind(memberId, identity.email, identity.displayName).run();
  } else if (member.status === "invited") {
    await env.DB.prepare(
      "UPDATE members SET status = 'active', display_name = COALESCE(display_name, ?) WHERE id = ? AND status = 'invited'"
    ).bind(identity.displayName, memberId).run();
  }

  // A verified current GitHub owner is dynamically synchronized to every active workspace tenant.
  // Suspended local memberships remain suspended and are never silently reactivated.
  await env.DB.prepare(`INSERT INTO organization_members (organization_id, member_id, role, status)
    SELECT id, ?, 'owner', 'active' FROM organizations WHERE status = 'active'
    ON CONFLICT(organization_id, member_id) DO UPDATE SET role = 'owner'
    WHERE organization_members.status = 'active'`).bind(memberId).run();

  const sql = `SELECT m.id, m.email, m.display_name AS displayName,
                      o.id AS organizationId, o.name AS organizationName,
                      om.role
                 FROM members m
                 JOIN organization_members om ON om.member_id = m.id
                 JOIN organizations o ON o.id = om.organization_id
                WHERE lower(m.email) = lower(?)
                  AND m.status = 'active'
                  AND om.status = 'active'
                  AND om.role = 'owner'
                  AND o.status = 'active'
                  ${requestedOrganizationId ? "AND o.id = ?" : ""}
                ORDER BY o.created_at
                LIMIT 2`;
  const statement = requestedOrganizationId
    ? env.DB.prepare(sql).bind(identity.email, requestedOrganizationId)
    : env.DB.prepare(sql).bind(identity.email);
  const memberships = await statement.all<AuthenticatedMember>();
  const rows = memberships.results || [];
  if (rows.length === 0) {
    throw new AuthError("OWNER_MEMBERSHIP_REQUIRED", "No active owner workspace membership is available.");
  }
  if (!requestedOrganizationId && rows.length > 1) {
    throw new AuthError("ORGANIZATION_SELECTION_REQUIRED", "Select an organization before continuing.");
  }
  const row = rows[0];
  if (!row) throw new AuthError("OWNER_MEMBERSHIP_REQUIRED", "No active owner workspace membership was found.");
  return row;
}

export class AuthError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "AuthError";
  }
}
