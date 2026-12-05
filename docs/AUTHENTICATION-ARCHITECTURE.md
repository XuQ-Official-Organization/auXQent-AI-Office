# Authentication Architecture Decision — GitHub OAuth

**Status:** Implemented on feature branch; pending final review and owner-side OAuth configuration  
**Date:** 2026-12-05  
**Scope:** aûXQént AI Office Worker authentication only  
**Production impact:** None. This decision document does not change Worker settings, secrets, D1, or deployment.

## Context

The existing `src/auth.ts` verifies Cloudflare Access JWTs and maps the verified email to an active D1 organization membership. Cloudflare Access onboarding is blocked for the owner because the Zero Trust setup requires payment details. The application currently has no alternate login provider.

The existing authorization model must remain authoritative: D1 membership status, role policy, organization selection, project visibility, and tenant predicates continue to govern access after identity is authenticated.

## Decision

Add GitHub OAuth 2.0 Authorization Code flow with PKCE as the primary no-card identity provider. Preserve Cloudflare Access JWT verification as an optional provider. The authentication dispatcher must fail closed when neither provider is configured.

### GitHub identity and organization checks

- Request only `read:org user:email`; do not request `repo`, `admin:org`, or write scopes.
- Use the authenticated-user endpoint to obtain the immutable numeric GitHub user ID and login.
- Require a verified primary email from the authenticated user's email list; map that email to an active D1 member, a pending invitation, or the exact pinned owner identity before issuing a session.
- Verify active membership in `XuQ-Official-Organization` using the authenticated user's organization-membership endpoint. Treat missing membership, non-active membership, API errors, and insufficient scopes as denial; do not fall back to public membership data.
- Configure the owner using immutable `OWNER_GITHUB_ID`, not a mutable login name. Retain `OWNER_EMAIL` only for the existing bootstrap/member mapping contract.
- D1 remains the source of application roles and tenant authorization. GitHub organization membership is an additional admission check, not a replacement for D1 membership. Pending invitees cannot use ordinary protected APIs until invitation acceptance creates/activates their D1 membership.

GitHub recommends validating organization access at each new authentication and storing the durable user ID. See:
- https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps
- https://docs.github.com/en/rest/orgs/members#get-organization-membership-for-a-user
- https://docs.github.com/en/rest/users/emails#list-email-addresses-for-the-authenticated-user

### OAuth flow

1. `GET /auth/login` creates cryptographically random `state` and PKCE verifier/challenge (S256), signs the short-lived state payload with a Worker-only HMAC key, sets a Secure HttpOnly SameSite=Lax `__Host-` cookie, then redirects to GitHub.
2. `GET /auth/callback` verifies cookie signature, state equality, age, and callback path; exchanges the one-time code server-to-server with the exact redirect URI and PKCE verifier; obtains the GitHub user ID, login, verified primary email, and active organization membership.
3. Admit only an active D1 member, an email with a pending unexpired invitation to an active D1 organization, or the configured owner whose verified email and immutable GitHub numeric ID both match. A pending invitee receives a limited session so they can use the separate invitation-acceptance route; ordinary protected APIs still require active D1 membership. The pinned owner may sign in before bootstrap so the owner-only bootstrap route remains reachable.
4. Create a fresh random 256-bit opaque session ID. Store only its SHA-256 hash in D1 and issue the raw ID only in a Secure HttpOnly SameSite=Lax `__Host-` cookie.
5. Every protected API request validates the session hash, expiry, revocation, idle timeout, and current D1 membership/role. Never trust a client-supplied user ID, role, organization ID, or email.

### Session policy

- Cookie: `__Host-auxqent_session`; `HttpOnly; Secure; SameSite=Lax; Path=/`; no Domain attribute.
- Opaque session ID: 32 random bytes from Web Crypto; SHA-256 hash stored in D1.
- Absolute lifetime: 24 hours. Idle lifetime: 1 hour, checked server-side.
- Update `last_seen_at` at a bounded interval (for example, no more than once every five minutes) to avoid unnecessary D1 writes.
- Logout revokes the server-side session and clears the cookie. On each new session insert, a D1 trigger prunes expired sessions and sessions revoked for more than 30 days.
- Role and membership status are re-read from D1 for each protected request, so local suspension and role changes take effect immediately.
- GitHub organization membership is checked at login. With no GitHub access token retained, removal from the GitHub organization may remain effective in an existing session until its bounded expiry; document and test this maximum revocation window. Do not store long-lived GitHub access tokens merely to avoid this bounded window without a separate security review.

### CSRF, abuse, and privacy

- Preserve the existing global same-origin Origin check for state-changing routes.
- OAuth `state` + PKCE protect the authorization callback. Require exact callback URL matching.
- Logout is POST-only and uses the existing Origin guard.
- Rate-limit login initiation and callback attempts using a dedicated D1 fixed-window limiter keyed by a keyed hash of the Cloudflare client IP. Fail closed if the client IP or limiter storage is unavailable. Keep this separate from the authenticated member write limiter.
- Turnstile is optional defense-in-depth, not a prerequisite for correctness. Do not make the login flow depend on it until configured and tested.
- Audit login success/failure and logout without logging OAuth codes, access tokens, raw session IDs, secrets, or full email addresses. On each new audit write, a D1 trigger clears keyed IP and user-agent metadata from records older than 30 days and removes audit events older than 180 days.
- Use generic denial responses for non-members to avoid disclosing organization membership.

## Database migration

Add `0009_auth_sessions.sql` after the existing migration 0008. Follow the repository's migration convention: plain non-idempotent DDL; Wrangler's migration ledger controls one-time application. Never manually re-run a migration.

The migration should create:
- `auth_sessions`: hashed session ID primary key, GitHub numeric user ID, login, verified email, display name, creation/last-seen/absolute-expiry timestamps, and revocation timestamp.
- `auth_audit_log`: event type, optional GitHub numeric user ID, keyed-hashed client IP, bounded/truncated user-agent metadata, and timestamp.
- `auth_rate_limits`: keyed-hashed client IP, fixed-window start, request count, and update time for unauthenticated OAuth abuse control.

Add indexes for expiry and audit chronology. Do not add OAuth access-token storage or an OAuth state table unless implementation proves it necessary and the security review approves it.

## Route and compatibility requirements

- Add `/auth/login`, `/auth/callback`, and POST `/auth/logout`.
- Add a small authenticated session/status endpoint for the browser UI.
- Preserve `/api/health` as a minimal non-sensitive health check.
- Keep `/api/bootstrap` and invitation acceptance owner/member protected through the same identity dispatcher; do not leave Access-only bypasses.
- Preserve all existing API authorization checks and D1 tenant predicates.
- Static assets may remain publicly cacheable only if they contain no private workspace data. All API responses and auth responses must use `Cache-Control: no-store`.
- Do not expose OAuth client secret, HMAC key, session ID, GitHub token, or raw identity claims to the browser.

## Configuration

Worker-only secrets:
- `GITHUB_CLIENT_SECRET`
- `OAUTH_STATE_SIGNING_KEY` (high-entropy random key; used only for state-cookie HMAC)

Non-secret variables:
- `GITHUB_CLIENT_ID`
- `GITHUB_ORG= XuQ-Official-Organization`
- `OWNER_GITHUB_ID` (immutable numeric ID; owner must confirm)
- `OWNER_EMAIL` (existing owner email mapping)
- `APP_ORIGIN` (exact production origin)

Never put secret values in Git, frontend assets, logs, issue comments, or this document.

## Required verification before release

- OAuth state mismatch, expired state, invalid HMAC, missing cookie, callback replay, and PKCE mismatch all fail closed.
- Token exchange and GitHub API errors fail closed; no local fallback or anonymous access.
- Unverified/missing primary email, non-member organization account, suspended D1 member, and inactive organization membership are denied.
- A valid organization member with active D1 membership receives a session; role and organization selection continue to come from D1.
- Cookie attributes, session hash-at-rest, idle and absolute expiry, logout revocation, replay denial, and session revocation are tested.
- CSRF Origin checks cover all mutation routes including logout.
- Login rate limiting, audit redaction, CSP, cache controls, and secret non-disclosure are verified.
- Test existing Access JWT flow remains functional when Access configuration is present.
- Test fail-closed behavior when neither provider is configured.
- Run full CI, security/dependency/secret scans, cross-tenant tests, and browser/mobile E2E before requesting review.

## Explicit non-goals

This change does not enable task execution, automation execution, AI providers, paid services, external MCP execution, cron triggers, production settings, production secrets, production D1 migrations, or production deployment. It does not merge any pull request.
