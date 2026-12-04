# aûXQént AI Operations Workspace Security Threat Model

Status: **DRAFT — NOT A SECURITY APPROVAL**

This document records the trust boundaries and minimum controls required before staging or production. It does not replace an independent security review.

## Assets

- Organization records, members, roles, projects, tasks, conversations, knowledge, and private research.
- Cloudflare Access identity assertions and tenant membership.
- Provider configuration, quota ledgers, model metadata, and any future credentials.
- MCP server endpoints, tool manifests, grants, and approval records.
- Task artifacts, provenance, audit events, exports, and retention policies.
- Deployment configuration and production data.

## Trust boundaries

1. **Browser to Worker:** The browser is untrusted. Every write must validate origin, content type, payload size, shape, and authorization server-side.
2. **Access identity to tenant membership:** A valid Access identity is not sufficient. The Worker must resolve an active organization membership and role before returning tenant data.
3. **Tenant to tenant:** Every data query and mutation must include the active organization ID. IDs supplied by the client are untrusted references.
4. **Member to agent:** Agents must not inherit member permissions. A future agent runtime needs its own identity, scoped capability grants, and server-side policy evaluation.
5. **Workspace to external services:** Provider, automation, deployment, and MCP integrations are disabled until individually reviewed and explicitly approved.
6. **Staging to production:** Staging and production credentials, databases, secrets, and deployment permissions must remain separate.

## Threats and required mitigations

| Threat | Required control | Current state |
|---|---|---|
| Cross-tenant IDOR | Tenant predicates on reads/writes; cross-tenant integration tests | Tenant predicates exist; systematic isolation tests are missing |
| Forged identity | Verify Cloudflare Access JWT signature, issuer, audience, expiry | Access verification implemented; production configuration not revalidated here |
| Role escalation | Deny-by-default policy; owner-only sensitive operations; protect owner role | Initial RBAC and member-management guards implemented; full route matrix review remains |
| CSRF | Exact Origin validation for state-changing browser requests | Implemented on many mutation routes; exhaustive route audit remains |
| Oversized/malformed input | Content-type checks, body limits, strict validation | Implemented on many routes; centralized schema validation and fuzz tests remain |
| Invitation theft/replay | High-entropy single-use token, hash at rest, email binding, expiry, revocation | Implemented; token delivery is manual and operational handling needs review |
| Secret leakage | Never store secrets in ordinary D1 rows or return them to the browser; use approved secret bindings | AES-256-GCM vault primitives and tenant-bound ciphertext schema are prepared on the provider-readiness branch; no credentials are collected, the vault is not wired to provider routes, and the Worker key is not configured |
| Prompt injection / agent misuse | Treat external content as untrusted; capability allowlists; approval before side effects | Agent runtime is not implemented; capability metadata is not yet enforced by an agent executor |
| AI cost escalation | Verified free eligibility, atomic quota reservations, hard limits, no paid fallback | Policy primitives and quota schema exist; provider adapter and atomic ledger enforcement are missing |
| MCP SSRF / tool abuse | Endpoint allowlist, DNS/IP revalidation, egress restrictions, tool schema validation, approval, kill switch | Registry accepts HTTPS endpoints and rejects common private hosts; no network calls or execution are implemented |
| Queue duplication / stale workers | Idempotency keys, atomic leases, heartbeats, bounded retries, dead-letter handling | Schema and pure helper functions exist; worker lifecycle is missing |
| Audit tampering | Append-only access, protected retention, correlation IDs, restricted export | Audit events are written by routes; append-only DB enforcement and tamper-evidence are missing |
| XSS | Context-safe rendering, CSP, output encoding | UI generally uses textContent; CSP and automated XSS tests remain |
| Abuse / brute force | Edge rate limits, account protections, request quotas | Not implemented or verified |
| Data loss | Backups, restore drills, retention and export verification | Not implemented or verified |

## Provider credential vault status

The provider-readiness branch adds AES-256-GCM encryption/decryption primitives, fresh 96-bit IVs, authenticated organization/provider/credential-kind context, key version checks, strict input bounds, and fail-closed behavior. Migration 0008 adds tenant-bound ciphertext storage with consistency triggers. The helper is not yet connected to provider setup routes. No plaintext credential is stored, no encryption key is configured, and no provider is connected. This is preparation, not security approval or activation.

## Non-negotiable execution gates

- No paid provider or paid model fallback.
- No AI invocation unless the provider/model is verified free-eligible and a quota reservation succeeds atomically.
- No MCP network request or tool execution while the global switch is off.
- No external send, destructive data operation, secret write, or production deployment without verified owner approval.
- Approval records must not be treated as execution authorization unless the specific action rechecks the approver, requester, target, expiry, and current policy at execution time.
- Agent capabilities are not authorization until the runtime enforces them on every tool/action.
- Never log Access assertions, invitation tokens, API keys, provider credentials, or full private knowledge content.
- Never run migrations, staging writes, production writes, merges, or deployments without the required explicit owner approval.

## Required pre-release evidence

- Threat-model review signed off by an independent reviewer.
- Automated tests for every role/action combination and cross-tenant access attempt.
- API integration tests for invitation replay, membership suspension, private/project knowledge, participant visibility, and all write routes.
- CSRF, rate-limit, input-fuzzing, dependency, secret-scanning, CSP, and XSS verification.
- Queue concurrency, idempotency, retry, lease-expiry, cancellation, and recovery tests.
- Free-quota exhaustion tests with zero paid fallback.
- MCP deny-by-default, endpoint validation, grant expiry/revocation, approval, and emergency-disable tests.
- D1 migration tested on isolated staging data; backup and restore drill.
- Mobile viewport, keyboard accessibility, and browser E2E evidence.
- Release candidate approval and separate production deployment approval.
