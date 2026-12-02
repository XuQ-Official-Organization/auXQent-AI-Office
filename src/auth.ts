import { createRemoteJWKSet, jwtVerify } from "jose";
import type { AuthenticatedMember, Env } from "./types";

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function getJwks(teamDomain: string) {
  const issuer = teamDomain.startsWith("https://") ? teamDomain : `https://${teamDomain}`;
  let jwks = jwksCache.get(issuer);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
    jwksCache.set(issuer, jwks);
  }
  return { issuer, jwks };
}

export async function requireMember(request: Request, env: Env): Promise<AuthenticatedMember> {
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) {
    throw new AuthError("AUTH_NOT_CONFIGURED", "Authentication is not configured.");
  }

  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) throw new AuthError("AUTH_REQUIRED", "Sign-in is required.");

  const { issuer, jwks } = getJwks(env.ACCESS_TEAM_DOMAIN);
  let payload;
  try {
    ({ payload } = await jwtVerify(token, jwks, {
      issuer,
      audience: env.ACCESS_AUD,
      algorithms: ["RS256"],
    }));
  } catch {
    throw new AuthError("AUTH_INVALID", "The sign-in session could not be verified.");
  }

  const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
  if (!email) throw new AuthError("AUTH_EMAIL_MISSING", "The verified identity has no email claim.");

  const row = await env.DB.prepare(
    `SELECT m.id, m.email, m.display_name AS displayName,
            o.id AS organizationId, o.name AS organizationName,
            om.role
       FROM members m
       JOIN organization_members om ON om.member_id = m.id
       JOIN organizations o ON o.id = om.organization_id
      WHERE lower(m.email) = ?
        AND m.status = 'active'
        AND om.status = 'active'
        AND o.status = 'active'
      ORDER BY CASE om.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END
      LIMIT 1`
  ).bind(email).first<AuthenticatedMember>();

  if (!row) throw new AuthError("MEMBERSHIP_REQUIRED", "This account is not an active member of an organization.");
  return row;
}

export class AuthError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "AuthError";
  }
}
