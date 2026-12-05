# XûQ Central Command Center — Security Threat Model

**Status:** Development threat model; not an independent security certification.  
**Scope:** Cloudflare Worker API, Cloudflare Access identity, D1 data plane, browser workspace, integrations, AI Providers, MCP registry, Automation, Task Engine, Knowledge, Messenger, and administrative control plane.

## 1. Security objectives

1. Keep every record and operation scoped to the authenticated owner.
2. Prevent secrets from reaching browser responses, logs, audit payloads, or generated artifacts.
3. Keep paid AI, model inference, MCP tool execution, and automation triggers disabled until explicit approval and end-to-end controls exist.
4. Require exact-target, time-limited, one-time approval before sensitive provider or production operations.
5. Preserve auditable state transitions and immutable history for security-relevant records.
6. Prevent untrusted endpoint metadata from becoming an SSRF path when live provider or MCP discovery is introduced.

## 2. Assets and impact

| Asset | Security impact if compromised |
|---|---|
| Cloudflare Access subject and owner identity | Cross-tenant access, account takeover, unauthorized administration |
| D1 workspace records | Disclosure, corruption, or deletion of projects, tasks, knowledge, messages, and plans |
| Provider and MCP credentials | External account compromise and unauthorized API access |
| Approval records and action-policy state | Unauthorized production, provider, or external execution |
| AI routing profiles and budgets | Unexpected paid usage, data disclosure, or unsafe model behavior |
| MCP server and tool metadata | Untrusted tool invocation or remote endpoint abuse |
| Automation definitions and triggers | Repeated or cascading side effects |
| Audit and event records | Loss of accountability or concealment of unauthorized changes |
| Browser session and rendered content | XSS, phishing, or unauthorized actions in the owner's session |

## 3. Trust boundaries

1. **Browser → Worker API:** Browser input is untrusted. API routes must authenticate through Cloudflare Access, validate bounded payloads, and derive the owner identity from the verified Access identity—not from request-body owner IDs.
2. **Worker → D1:** Every tenant-owned read and write must include owner scoping. Database triggers reinforce owner relationships and immutable state where appropriate.
3. **Worker → credential vault:** Credentials are encrypted server-side with AES-256-GCM and associated with owner and connection identity. Plaintext credentials must never be returned to the browser.
4. **Worker → provider APIs:** No AI inference or provider mutation is currently enabled by the AI Provider control plane. Provider health checks and live model discovery remain future work.
5. **Worker → MCP endpoints:** MCP registration is metadata-only. No remote discovery, health check, or tool execution is enabled. Future endpoint access requires DNS/IP validation, egress controls, TLS validation, timeouts, and explicit authorization.
6. **Automation and agents:** Workflow plans and Central Agent intake are records only. Schedulers, autonomous agents, and external side effects remain disabled.
7. **GitHub and Cloudflare integrations:** Credentials and external operations must remain owner-scoped and must not be treated as trusted merely because a connection record exists.

## 4. Threat register and current controls

| Threat | Existing controls | Residual work |
|---|---|---|
| Spoofed identity / broken authentication | Cloudflare Access identity middleware; owner derived server-side | Verify production Access audience/domain configuration and session expiry behavior |
| IDOR / cross-tenant reads | Owner predicates in service/API queries; owner-bound database triggers; regression tests | Expand negative tests across every route and future multi-member roles |
| CSRF / unauthorized browser mutation | Same-origin Worker API and authenticated Access session | Complete explicit origin/CSRF review for all state-changing routes |
| XSS / stored injection | Escaped user content in workspace renderers; bounded text inputs | Add CSP, Trusted Types review, and broader DOM-XSS regression tests |
| SQL injection | Parameterized D1 statements; fixed allowlists for dynamic table/action names | Continue static review of all dynamic SQL and future query builders |
| Secret disclosure | AES-256-GCM vault; secret scanning; no credential-return routes | Key-version rotation, log redaction verification, and production secret custody review |
| Approval replay / target substitution | Exact owner/actor/action/target matching; expiry; conditional one-time consumption; execution-gate unit tests | Integrate the shared gate into every future sensitive mutation boundary and test concurrent races end-to-end |
| Automation runaway | Trigger enabled flag constrained to zero; dry-run-only runs; immutable bounded plans | Implement deterministic condition evaluation and missed-run recovery only after approval gates |
| Paid AI cost escalation | Paid AI and model execution constrained to zero/disabled at database layer | Budget metering and explicit owner approval before any enablement |
| MCP tool abuse | Tool enabled flag constrained to zero; external execution disabled; risk metadata; endpoint validation | DNS rebinding/egress defense, remote schema verification, tool sandboxing, and exact-target approvals |
| SSRF | HTTPS-only endpoints; local/private/reserved host rejection; query/fragment credentials rejected | Revalidate DNS results at connection time and pin/allowlist resolved addresses before any live connection |
| Audit tampering | Append-only triggers for approvals, task comments, Messenger, Automation, MCP, and Administration events | Define retention, export, and legal deletion controls without weakening audit integrity |
| Supply-chain compromise | Dependency audit and secret scanning in CI | Add signed artifact provenance, dependency update policy, and independent release review |
| Mutation abuse / brute-force writes | Owner-scoped atomic D1 fixed-window rate limits; credential, approval, Administration, MCP, Task, and general mutation classes; 429 with Retry-After; fail-closed behavior | Verify limits under concurrent load and complement with Cloudflare WAF / edge controls |
| Privilege escalation through delegated membership | Static role catalog, single immutable owner membership, no member invitation or role assignment API | Implement verified identity invitation, membership lifecycle, and approval-gated role assignment before adding any non-owner identity |
| Administrative audit spoofing | Owner-scoped audit rows require an active same-owner membership actor; audit history is append-only | Define retention/export and incident-response procedures |

## 5. High-risk execution policy

The following are intentionally unavailable:
- Production database writes and production deployment.
- Paid AI and all model inference.
- MCP tool execution and external MCP requests.
- Automation schedule/event execution.
- Autonomous agent actions and external side effects.

Before any of these capabilities is enabled, the release must demonstrate:
1. An authenticated owner and explicit capability grant.
2. A policy decision bound to exact owner, actor, action, target, environment, and risk.
3. A pending approval created and decided by the authorized owner.
4. Approval expiry and one-time consumption that is atomic and replay-safe.
5. Independent feature gates for production writes, staging writes, paid AI, and external execution.
6. Audit records for allow, deny, approval, consumption, and failure outcomes.
7. End-to-end tests proving denied actions never reach the side-effect boundary.

## 6. Data handling and retention

- Provider and MCP credentials are encrypted at rest and excluded from list responses.
- Message and operational event records are append-only where configured.
- Administration profile, preferences, and in-app notification settings are owner-scoped. The role catalog is not an authorization grant, and additional members remain disabled.
- MCP credentials use an authenticated-encryption context distinct from provider credentials and are removed locally when a server is revoked.
- State-changing API routes are rate-limited by authenticated owner and route class; the D1 limiter fails closed if migration 0023 is unavailable.
- Workspace exports and backup imports require owner authentication.
- Session/device inventory, data retention windows, export history, and safe account recovery are not yet implemented.
- No claim of compliance certification or independent penetration testing is made.

## 7. Release security gates

A production release is blocked until:
- All migrations are reviewed and applied to a dedicated staging environment with explicit owner approval.
- Tenant-isolation, CSRF, XSS, SSRF, secret-handling, rate-limit, and approval-race tests pass.
- Provider and MCP execution remain disabled unless separately approved and reviewed.
- Dependency and secret scans pass on the exact release commit.
- An independent security review and rollback plan are recorded.
- Production deployment and post-deployment verification receive explicit owner approval.
