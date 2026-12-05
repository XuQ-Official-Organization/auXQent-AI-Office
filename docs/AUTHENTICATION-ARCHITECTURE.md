# Authentication Architecture Decision — Dynamic GitHub Organization Owners

**Status:** Implemented on `feat/dynamic-org-owner-auth`; CI and isolated Cloudflare Preview passed; live owner sign-in and adversarial staging checks remain pending  
**Date:** 2026-12-05  
**Scope:** aûXQént AI Office authentication and owner authorization  
**Production impact:** None. No production Worker, D1, settings, or secrets were changed.

## Authorization policy

The GitHub organization `XuQ-Official-Organization` is the sole source of truth for who may act as an AI Office owner.

- Only users with an active GitHub organization membership whose role is `admin` receive AI Office owner access.
- GitHub's organization membership API defines `admin` as an organization owner and `member` as a non-owner.
- Every protected API request revalidates the current organization owner role through the GitHub App.
- Promotion to organization owner is synchronized only to the internal `xuq-nexus` workspace initialized by `/api/bootstrap`; it does not grant membership in unrelated tenant organizations.
- Demotion, removal, suspension, API errors, missing permissions, or unavailable verification deny access. A demoted user's local owner role is downgraded to `viewer` when GitHub explicitly reports a non-owner or non-member result.
- A locally suspended AI Office member remains suspended even if they are a current GitHub organization owner.
- No fixed owner email, GitHub login, numeric user ID, or static owner allowlist is used.
- Cloudflare Access JWTs cannot bypass GitHub owner verification. A GitHub session is required.

## GitHub OAuth identity

Use GitHub OAuth Authorization Code + PKCE with the minimum classic OAuth scopes:

- `read:org`
- `user:email`

The callback verifies the authenticated GitHub numeric user ID, login, verified primary email, and active organization membership with role `admin`. Non-owner members and pending memberships are denied before a workspace session is issued.

OAuth access tokens are transient and are not stored in D1. The application stores only a SHA-256 hash of a random opaque session ID.

## GitHub App live verification

Create a GitHub App and install it on `XuQ-Official-Organization` with only:

- Organization permissions: **Members — Read-only**
- No repository permissions
- No write permissions
- No webhook subscriptions required for the authorization path

Worker configuration:

Non-secret variables:
- `GITHUB_APP_ID`
- `GITHUB_APP_INSTALLATION_ID`
- `GITHUB_ORG=XuQ-Official-Organization`

Worker-only secret:
- `GITHUB_APP_PRIVATE_KEY`

The Worker signs a short-lived RS256 GitHub App JWT, exchanges it for an installation access token, then calls:

`GET /orgs/{org}/memberships/{username}`

The returned membership must satisfy all of:
- `state === "active"`
- `role === "admin"`
- returned immutable GitHub user ID equals the ID stored in the authenticated session

The installation token is used only in memory and is never persisted or logged. GitHub API errors fail closed. No long-lived token cache is used.

## Session and authorization flow

1. OAuth login creates cryptographically random `state` and PKCE verifier/challenge (S256), signs the short-lived state payload with a Worker-only HMAC key, and sets a Secure HttpOnly SameSite=Lax `__Host-` cookie.
2. Callback validates state, exchanges the one-time code server-to-server, verifies the GitHub identity and current active `admin` organization membership, and creates a session.
3. Every protected API request validates the opaque session hash, absolute expiry, idle timeout, revocation, and current GitHub organization owner role.
4. The current GitHub owner is synchronized into the internal `xuq-nexus` workspace as role `owner`. No membership is created in unrelated tenant organizations. Suspended local accounts and suspended local memberships are not reactivated.
5. A non-owner result denies the request and downgrades any existing local owner role to `viewer`. A GitHub API or App verification failure denies the request without granting access.
6. `/api/bootstrap` is available only to a currently verified GitHub organization owner. No fixed identity is required.

## Session policy

- Cookie: `__Host-auxqent_session`; `HttpOnly; Secure; SameSite=Lax; Path=/`; no Domain.
- Session ID: 32 random bytes from Web Crypto; SHA-256 hash stored in D1.
- Absolute lifetime: 24 hours.
- Idle lifetime: 1 hour.
- Logout revokes the server-side session and clears the cookie.
- API and authentication responses use `Cache-Control: no-store`.

## Failure behavior

Fail closed for:
- Missing or expired session.
- Non-owner or inactive GitHub organization membership.
- GitHub user ID mismatch.
- Missing GitHub App configuration or installation.
- Missing Members read permission.
- GitHub API 403/5xx, timeout, malformed response, or rate limit.
- Local member or organization suspension.
- D1 synchronization failure.

No local D1 owner role, Cloudflare Access assertion, email match, or cached role can override a failed live GitHub owner check.

## Required tests before release

- Active owner receives access.
- Ordinary active member is denied.
- Pending or removed member is denied.
- New organization owner is automatically provisioned as AI Office owner.
- Existing owner demoted to member loses access and local owner role.
- Removed or suspended GitHub member loses access.
- Multiple current GitHub organization owners are supported.
- GitHub API error, timeout, rate limit, missing permission, and malformed response all fail closed.
- GitHub numeric ID mismatch is denied.
- Local AI Office suspension remains authoritative.
- Cloudflare Access JWT alone cannot bypass GitHub owner verification.
- OAuth state, PKCE, cookie, idle/absolute expiry, logout, and replay protections remain covered.
- Full typecheck, unit tests, UI integrity, D1 migration validation, repository security, Preview health, and Preview UI checks pass on the current head. Live owner sign-in and adversarial staging authorization checks remain pending.

## Explicit non-goals

This change does not enable task execution, automation execution, AI providers, paid services, external MCP execution, production migrations, production settings, production secrets, production deployment, or PR merging.
