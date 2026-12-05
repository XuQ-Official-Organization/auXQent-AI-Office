import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { readGitHubSession } from "./auth/github";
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
  if (request.headers.has("cf-access-jwt-assertion")) {
    return verifyCloudflareAccess(request, env);
  }

  const githubConfigured = Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET &&
    env.OAUTH_STATE_SIGNING_KEY && env.OAUTH_STATE_SIGNING_KEY.length >= 32 && env.GITHUB_ORG && env.APP_ORIGIN);
  const accessConfigured = Boolean(env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD);
  if (githubConfigured) {
    try {
      const identity = await readGitHubSession(request, env);
      if (identity) return { ...identity, provider: "github" };
    } catch {
      throw new AuthError("AUTH_SESSION_UNAVAILABLE", "The sign-in session could not be verified.");
    }
  }
  if (!githubConfigured && !accessConfigured) {
    throw new AuthError("AUTH_NOT_CONFIGURED", "Authentication is not configured.");
  }
  throw new AuthError("AUTH_REQUIRED", "Sign-in is required.");
}

export async function requireMember(request: Request, env: Env): Promise<AuthenticatedMember> {
  const identity = await verifyAccessIdentity(request, env);
  const requestedOrganizationId = request.headers.get("x-organization-id");
  const sql = `SELECT m.id, m.email, m.display_name AS displayName,
                      o.id AS organizationId, o.name AS organizationName,
                      om.role
                 FROM members m
                 JOIN organization_members om ON om.member_id = m.id
                 JOIN organizations o ON o.id = om.organization_id
                WHERE lower(m.email) = ?
                  AND m.status = 'active'
                  AND om.status = 'active'
                  AND o.status = 'active'
                  ${requestedOrganizationId ? "AND o.id = ?" : ""}
                ORDER BY CASE om.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END
                LIMIT 2`;
  const statement = requestedOrganizationId
    ? env.DB.prepare(sql).bind(identity.email, requestedOrganizationId)
    : env.DB.prepare(sql).bind(identity.email);
  const memberships = await statement.all<AuthenticatedMember>();
  const rows = memberships.results || [];
  if (rows.length === 0) {
    throw new AuthError("MEMBERSHIP_REQUIRED", "This account is not an active member of the selected organization.");
  }
  if (!requestedOrganizationId && rows.length > 1) {
    throw new AuthError("ORGANIZATION_SELECTION_REQUIRED", "This account belongs to more than one organization. Select an organization first.");
  }
  const row = rows[0];
  if (!row) throw new AuthError("MEMBERSHIP_REQUIRED", "No active organization membership was found.");
  return row;
}

export class AuthError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "AuthError";
  }
}
