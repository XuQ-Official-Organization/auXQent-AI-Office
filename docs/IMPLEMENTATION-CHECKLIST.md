# aûXQént AI Office — Complete Implementation Checklist

**Rule:** Do not mark an item complete until code, integration, tests, security, and operational verification all pass. Status starts as NOT STARTED unless verified.

Legend: `NOT STARTED` · `IN PROGRESS` · `BLOCKED` · `VERIFIED`

## A. Foundation and governance
- [ ] Product scope and domain model
- [ ] Threat model and trust boundaries — DRAFT documented in `docs/SECURITY-THREAT-MODEL.md`; independent review and sign-off remain open.
- [ ] Architecture decision records
- [ ] Zero-cost policy and quota safeguards
- [ ] Environment separation and configuration validation
- [ ] Contribution and review rules

## B. Organization
- [ ] Organization profile and settings — IN PROGRESS; owner-only profile rename with revision guard; full organization settings and ownership recovery remain.
- [ ] Departments and teams
- [ ] Membership and invitations — IN PROGRESS; owner/admin create/list/revoke and authenticated single-use acceptance APIs, member directory, role changes, suspension/reactivation UI, and inviter notification on acceptance; token sharing remains manual, and ownership transfer/recovery is not implemented.
- [ ] Roles and permission matrix
- [ ] Organization-scoped data isolation
- [ ] Ownership transfer and account recovery policy

## C. Projects
- [ ] Project CRUD and lifecycle — IN PROGRESS; create/update and milestone workflow present; archive/delete lifecycle and project-scoped resource enforcement remain.
- [ ] Project members and permissions — IN PROGRESS; tenant-scoped list/upsert/remove APIs with owner/admin policy checks and audit events; project-level access enforcement across every resource and API integration tests remain.
- [ ] Milestones, goals, and status — IN PROGRESS; tenant-scoped list/create/status-update APIs and project dialog UI added; runtime API tests and full goal/dependency support remain.
- [ ] Project-linked tasks and knowledge
- [ ] Project activity and reporting

## D. Agent workforce
- [ ] Agent directory and profiles
- [ ] Agent role, department, and responsibility
- [ ] Agent instructions and versioning — IN PROGRESS; owner/admin read/update API, revision history, audit records, and editor UI. Capability grant/revoke APIs and UI use an allowlist that excludes external execution, MCP, provider, deployment, and secret actions; agent-side enforcement and revision concurrency tests remain.
- [ ] Skill/capability registry
- [ ] Tool grants and least-privilege enforcement
- [ ] Agent budgets and free-model eligibility
- [ ] Agent status, health, and activity
- [ ] Agent rooms and working context

## E. Central Agent and orchestration
- [ ] Central Agent plan intake — IN PROGRESS; authenticated validate/create/list/detail/update/cancel APIs persist validated plans as tenant-scoped drafts; the Central Agent workspace UI builds task lists, assigns active agents, displays saved plans, edits drafts with revision guards, requests owner approval, and cancels drafts. Edits/cancellation require creator/owner/admin access, draft status, and optimistic revision guards.
- [ ] Structured plan generation and validation — IN PROGRESS; strict Central Agent plan schema validation now checks goal/task bounds, unknown fields, registered agent assignments, dependency references, duplicate IDs, and cycles. Authenticated `/api/central-agent/plans/validate` endpoint now checks plans against active tenant agents and returns a non-executable validation result. AI plan generation, owner-approval integration, and delegation remain incomplete.
- [ ] Task decomposition and dependency graph
- [ ] Delegation and assignment
- [ ] Policy check before every action
- [ ] Human approval flow — IN PROGRESS; Central Agent draft plans can request owner approval; owner decisions synchronize plan state and approved plans can queue typed allowlisted tasks. The scheduled executor remains disabled by default and is not deployed; broader approval coverage and runtime verification remain.
- [ ] Queue producer/consumer — IN PROGRESS; owner approval atomically queues validated plans and dependencies. A scheduled, default-off consumer now runs only the typed `artifact.create_text` action for an active same-tenant agent with the explicit `task.artifact.create_text` capability. It uses lease-token guarded lifecycle transitions, fresh lease timestamps, SHA-256 provenance, and a task-scoped idempotency key across retries. Arbitrary code, shell, URLs, provider calls, and MCP execution are not supported. `TASK_EXECUTION_ENABLED=false`; Cron configuration is template-only and no deployed worker or D1 migration has been verified. Broader action handlers, authenticated agent runtime, and runtime verification remain.
- [ ] Idempotency and duplicate protection — IN PROGRESS; task draft creation uses idempotency; typed artifact execution now uses a unique task-scoped key and verifies existing content hash across retries. Broader action-side-effect idempotency remains.
- [ ] Leases, heartbeats, and expiry recovery — IN PROGRESS; unique-token claim, heartbeat, start, completion, and expired-lease recovery primitives are tenant-scoped and tested. Scheduled recovery remains disabled unless explicitly enabled; an hourly cron is documented in the template only, with no deployed cron or live worker.
- [ ] Bounded retries and backoff — IN PROGRESS; the typed task worker records failed attempts and uses max_attempts, bounded retry delay, retry_wait promotion, and terminal failure. Expired leases are abandoned and recovered by a separate default-off maintenance handler; dead-letter inspection and replay controls remain.
- [ ] Cancellation and timeout
- [ ] Dead-letter/recovery handling — PARTIAL; expired attempts are marked abandoned and exhausted tasks become failed; dedicated dead-letter storage, inspection, and replay controls remain.
- [ ] Task result and artifact provenance — IN PROGRESS; tenant-scoped artifact APIs, SHA-256 provenance, event history, attempt-history API, and execution-attempt detail UI exist. The typed worker can now create text artifacts under an active lease; real D1 runtime verification, full E2E, and additional artifact types remain.

## F. AI Office experience
- [ ] Office overview/dashboard
- [ ] Department and room navigation
- [ ] Agent work status and activity
- [ ] Task board and task detail
- [ ] Messenger and task-linked conversations — IN PROGRESS; conversation participant APIs, roster UI, membership-scoped visibility, message notifications, and read-state tracking. Participant list reads now enforce project visibility; add/remove operations require organization owner/admin or conversation creator and validate project scope; task linking and full notification delivery remain.
- [ ] Notifications and unread state — IN PROGRESS; member-scoped list/unread-count/read APIs, automatic unread-count navigation badge, notification event generation for key flows, and tenant-isolation/read-state API tests exist; notification inbox pagination, delivery channels, and browser E2E remain.
- [ ] Mobile responsive layout
- [ ] Accessibility and keyboard support

## G. Shared Brain and Knowledge
- [ ] Knowledge document CRUD — IN PROGRESS; create/update/search/revision history APIs and UI now support project visibility with project-role enforcement; delete/archive and full lifecycle remain.
- [ ] Categories, tags, and source provenance
- [ ] Decisions and rationale
- [ ] Lessons learned
- [ ] Research records — IN PROGRESS; visibility-aware create/list APIs and Shared Brain form; update/delete and source verification remain.
- [ ] Project and agent notes
- [ ] Permission-aware search
- [ ] Revision history
- [ ] Export and backup path
- [ ] Retention and deletion policy

## H. Automation
- [ ] Automation definitions
- [ ] Trigger and schedule validation — IN PROGRESS; bounded interval schedule validation (15 minutes–7 days), strict configuration allowlist, paused-only creation API, schedule interval UI, and an idempotent 15-minute scheduler tick that creates pending automation_runs are implemented and tested. The scheduler is feature-gated off by default; automation action execution is not implemented.
- [ ] Safe execution context — NOT IMPLEMENTED; scheduler creates pending run records only and never interprets or executes action_config.
- [ ] Retry and failure policy
- [ ] Owner pause/disable controls
- [ ] Audit and quota accounting

## I. AI Providers
- [x] Organization-scoped provider registry and owner-only registration UI/API; providers default disabled.
- [x] Provider/model metadata registry and bounded model output settings; models default disabled and free eligibility remains unverified.
- [x] Atomic daily quota reservation helper with hard-cap conditional upsert and unit tests.
- [x] Provider-neutral credential vault primitives using AES-256-GCM, fresh 96-bit IVs, tenant/provider/credential-kind authenticated context, key versioning, strict input bounds, and fail-closed behavior.
- [x] Provider adapter contracts for health checks, model discovery, inference, model capability metadata, usage metadata, and bounded request inputs; registry starts empty and does not activate or call providers.
- [x] Adapter registry tests cover empty/disabled state, duplicate and malformed keys, and no implicit network or inference calls.
- [x] Migration 0008 defines organization-bound encrypted credential storage with provider ownership triggers; migration is not applied to production.
- [x] Vault unit tests cover round-trip, tenant/provider context binding, IV uniqueness, missing/malformed keys, size limits, key versions, and tamper rejection.
- [x] Owner-only provider credential API and UI can encrypt/store credentials and revoke them; only credential status metadata is returned, plaintext is never returned, and provider/model execution remains disabled. Requires the Worker-only encryption secret before any credential can be stored.
- [x] Provider credential API boundary tests cover owner-only configuration, encrypted storage response redaction, and the invariant that storing a credential does not enable the provider; GitHub Actions Verify passed at `540d868f` with 155 tests across 14 files, TypeScript, browser JavaScript syntax, UI integrity, and ephemeral SQLite migration validation.
- [ ] Browser/E2E credential workflow tests and real D1 migration validation remain pending; no credential has been stored and migration 0008 is not applied.
- [ ] Provider selection and vendor-specific OAuth/API-key flows — deliberately deferred until owner chooses a provider.
- [ ] Provider/model discovery and live health checks — deliberately deferred until provider selection and explicit owner authorization.
- [ ] Runtime inference adapters, routing, retries, and safe fallback — deliberately disabled pending provider selection, quota policy, security review, and separate activation approval.
- [ ] Token-level usage accounting, verified quota limits, budget caps, cost controls, and provider-specific rate-limit handling.
- [x] Owner-only credential revocation marks the record revoked and erases stored ciphertext/IV with an audit record; vendor-side token revocation and key rotation remain deferred until provider selection.
- [ ] Emergency provider kill switch and verified provider/model disable enforcement.
- [ ] AI usage audit, privacy controls, prompt/data retention rules, and redaction tests.
- [ ] No paid-provider fallback; no provider may be selected or activated automatically.
## J. MCP
- [ ] MCP server registry — IN PROGRESS; owner-only server/tool registration and registry UI; servers/tools remain disabled, with no network connection or external execution.
- [ ] Tool manifest and schema validation
- [ ] Allow-list and per-tool scopes
- [ ] Policy evaluation and approval
- [ ] Timeouts and output-size limits
- [ ] Audit trail
- [ ] Disabled-by-default execution
- [ ] Explicit owner activation required
- [ ] Revocation and emergency kill switch

## K. Analytics and monitoring
- [ ] Task throughput and latency — PARTIAL; basic aggregate task counts exist, but no execution telemetry.
- [ ] Agent activity and success rates
- [ ] Queue depth and quota consumption — NOT IMPLEMENTED; no live queue consumer or enforced quota ledger.
- [ ] AI usage and daily remaining budget
- [ ] Error rates and health status — IN PROGRESS; database reachability, failed tasks, expired leases, and open incidents are exposed; automated collection and alerting remain.
- [ ] Audit event explorer — IN PROGRESS; tenant-scoped audit log read API and Security & Audit view added; filters, pagination, and access tests remain.
- [ ] Alerts and owner-visible incidents — IN PROGRESS; manual incident create/list/acknowledge/resolve APIs and UI; automated alert generation and delivery remain.
- [ ] Retention and export controls

## L. Administration and security
- [ ] Secure authentication/session lifecycle
- [ ] Server-side RBAC on every route
- [ ] Tenant isolation tests — NOT VERIFIED; tenant predicates exist in routes but cross-tenant request tests are not yet implemented.
- [ ] CSRF and rate limiting — IN PROGRESS; centralized same-origin Origin validation plus durable per-organization/member fixed-window limiting for authenticated POST/PUT/PATCH/DELETE routes (30 writes/minute) with fail-closed behavior and Retry-After response; migration 0003 and unit/API tests added. Unauthenticated invitation/bootstrap abuse controls, distributed edge-level throttling, and staging migration verification remain.
- [ ] Input validation and output encoding
- [ ] Security headers and CSP — IN PROGRESS; baseline CSP, frame, MIME-sniffing, referrer, permissions, cross-origin, and HSTS headers are applied to Worker responses and asserted in API boundary tests; CSP tuning and browser verification remain.
- [ ] Secret handling and redaction
- [ ] Immutable approval/audit history
- [ ] Backup and recovery procedure
- [ ] Account lockout and recovery path
- [ ] Dependency and supply-chain checks

## M. Verification and release
- [ ] Unit tests
- [ ] API/integration tests — PARTIAL; `tests/api.test.ts` exercises authenticated member resolution, cross-origin mutation rejection, missing-session denial, and tenant-scoped analytics/monitoring SQL bindings (5 API tests total). Broad mutation endpoint integration and adversarial cross-tenant tests remain.
- [ ] Database migration tests — IN PROGRESS; CI applies all migration SQL to an ephemeral SQLite database for schema smoke validation; D1 runtime compatibility and migration application are not yet verified.
- [ ] Queue/task lifecycle tests
- [ ] Authorization and tenant-isolation tests
- [ ] AI quota-exhaustion tests
- [ ] MCP-deny-by-default tests
- [ ] Accessibility checks
- [ ] Mobile viewport checks
- [ ] Performance and free-quota tests
- [ ] Security review — IN PROGRESS; draft threat model and release gates documented, but CSRF route audit, rate limiting, secret audit, independent review, and remediation evidence remain.
- [ ] Documentation review
- [ ] Release candidate verification
- [ ] Owner approval for production changes
- [ ] Production deployment (requires separate explicit approval)
- [ ] Post-deployment verification (requires deployment approval)

- [x] Added owner-only provider credential revocation API regression coverage. The test verifies tenant-scoped ciphertext/IV erasure, revoked status, conditional audit-event creation, and the invariant that provider execution remains disabled. GitHub Actions Verify run #997 passed for commit `32441cbd02ebff7ef908021c14ca13987f1b604e`: TypeScript, browser JavaScript syntax, UI integrity (295 unique HTML IDs; 261 literal JavaScript ID references), all 8 SQLite migration schema checks, and all 156 tests across 14 files. Repository-level verification only; migration 0008 is not applied to live D1 and no provider credential is configured.

- [x] Strengthened provider credential revocation regression coverage to assert the exact tenant/provider/kind parameters used by the ciphertext-erasure update and to verify that a missing active credential produces no audit event and returns not found. GitHub Actions Verify run #1000 passed for commit `010f4e3fd9e7a1d33abceea53b42380ab26a331e`: TypeScript, browser JavaScript syntax, UI integrity, all 8 SQLite migration schema checks, and all 157 tests across 14 files. Repository-level verification only; live D1 migration 0008 remains unapplied and provider execution remains disabled.

- [x] Added fail-closed provider-vault and cross-origin credential-write regression tests: missing encryption key returns 503 without any credential write, and a foreign origin is rejected before provider lookup. Verify run #1001 passed for commit `1c42906e8008ad4a37de571bf4039295b53c14ca`: TypeScript, JavaScript syntax, UI integrity, all 8 SQLite migration schema checks, and all 159 tests across 14 files. Repository-level verification only; live D1 migration 0008 remains unapplied and provider execution remains disabled.

## Current verified status

- [x] Verification workflow now queues runs instead of cancelling an in-progress check when another commit is pushed; CI run #668 passed for commit `8ea9727a` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests).
- [x] Central Agent execution approval requests now require a tenant-scoped existing draft plan, transition it to `pending_approval` with an optimistic revision guard, and record the linked approval/audit event; owner decisions transition the plan to `approved` or `rejected` without executing it. CI run #670 passed for commit `14251e24` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). Runtime execution remains disabled and incomplete.
- [x] Owner approval now atomically queues all validated Central Agent plan tasks with their dependency graph, initial task events, and audit record; stored plan data and registered agent assignments are revalidated before enqueue. API regression coverage verifies a two-task dependent plan is queued while execution remains disabled. CI run #693 passed for commit `4cbe1f2d` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). No worker consumes or executes the queued tasks yet.
- [x] Task cancellation now marks an active leased/running attempt `abandoned`, records `TASK_CANCELLED`, and preserves the cancellation event/audit trail; this prevents a cancelled task from leaving an apparently live attempt. Regression test added. CI run #712 passed for commit `febd239f` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests).
- [x] Hardened the Central Agent approval enqueue transaction to verify that every approval, plan, task, dependency, event, and audit write reports exactly one change before returning success. The two-task dependency regression test now models all batch statements. CI run #703 passed for commit `10375afb` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests).
- [x] Added regression tests confirming owner rejection transitions the plan to `rejected` without queueing tasks, and that execution approval requests cannot target non-plan resources. CI run #710 passed for commit `f96919a8` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests).
- [x] Added Central Agent plan access regression tests confirming foreign-tenant plans are not disclosed and non-creator members cannot edit another member's draft. CI run #717 passed for commit `30cfe725` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests).
- [x] Added the Central Agent workspace view with a task builder, active-agent assignment, dependency IDs, draft plan register, details, approval request, and draft cancellation controls. UI uses authenticated same-origin APIs and text-only DOM rendering; CI run #694 passed for commit `4cbe1f2d` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). Browser interaction and mobile-device E2E testing remain open.
- [x] Added draft editing to the Central Agent workspace: fetches the stored revision, repopulates task/dependency fields, submits optimistic-revision PATCH updates, and supports cancelling edit mode. CI run #724 passed for commit `4fd76e35` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). Real-browser and mobile interaction tests remain open.

- [x] Repository identity and isolated working branch verified.
- [x] README project-status and release-blocker documentation refreshed; CI run #557 passed for commit `67e146d` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests).
- [x] Task-plan validation hardened against malformed plan input, more than 100 tasks, invalid/oversized task IDs, malformed dependency lists, and duplicate dependency edges; regression tests added. CI run #562 passed for commit `9700a16b` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). This validates planning input only; no task execution worker is enabled.
- [x] Added an atomic D1 task-claim primitive that filters by organization, queued state, availability time, retry limit, and successful dependencies; writes the task lease, attempt record, and task event in one D1 batch; and issues a unique lease token. Unit tests cover claim selection SQL, no-work behavior, and input bounds. CI run #574 passed for commit `9e7fa4cc` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). No worker consumer or task execution is enabled.
- [x] Added lease heartbeat, leased-to-running transition, and lease-token-guarded success completion helpers. These update task rows, attempt records, and event history in D1 batches and reject expired or mismatched lease ownership. Regression tests cover the SQL boundaries and helper behavior. CI run #588 passed for commit `dfac377a` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). These are worker lifecycle primitives, not an active consumer or executor.
- [x] Added lease-token-guarded failure handling, bounded retry scheduling, retry promotion, and expired-lease recovery. Failed attempts record error metadata; retries respect max_attempts; expired leases abandon the attempt and return the task to retry_wait or terminal failed. CI run #606 passed for commit `d99aac5a` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). Dedicated dead-letter storage and a live executor remain open.
- [x] Added a scheduled task-maintenance entry point that recovers expired leases and promotes due retries across a bounded set of active organizations. It is fail-closed behind TASK_MAINTENANCE_ENABLED and does nothing when the flag is absent or false; regression tests verify this default-off behavior. CI run #606 passed for commit `d99aac5a`. No cron schedule is configured and no D1 maintenance ran during implementation.
- [x] Added strict Central Agent plan validation for a bounded goal and 1–100 tasks, explicit task fields only, registered agent assignment checks, dependency validation, duplicate-ID rejection, and cycle detection. Unknown top-level/task fields are rejected, so tool payloads cannot be smuggled through the plan schema. Regression tests cover valid plans and malformed/unsafe inputs. CI run #614 passed for commit `ac271aeb` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). This validates supplied plans only; AI plan generation, persistence, approvals, and delegation remain incomplete.
- [x] Added authenticated Central Agent plan validation API (`POST /api/central-agent/plans/validate`). It applies the task-create role policy, tenant-scopes active-agent lookup, enforces JSON/body-size limits, rejects malformed plans, and always returns `executionEnabled: false`; API tests cover valid dependency ordering and rejection of injected action fields. CI run #620 passed for commit `3d0444c5` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). This endpoint validates client-supplied plans only; it does not generate, persist, approve, delegate, or execute tasks.
- [x] Added migration `0004_central_agent_plans.sql` and authenticated `POST/GET /api/central-agent/plans` routes. Validated plans are persisted as `draft` with tenant/creator scope, normalized plan JSON, dependency-first dispatch order, and audit event; reads are tenant-scoped and restricted to creator or owner/admin. API tests cover draft creation, non-executable status, and organization scoping. CI run #629 passed for commit `c7f8f7dc` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). The migration has only been validated against ephemeral SQLite in CI; it has not been applied to any D1 database.
- [x] Added Central Agent plan detail reads and optimistic-revision draft updates. Only the creator or owner/admin can edit, only `draft` plans are editable, updates revalidate active agent assignments and dependencies, and the revision guard plus audit event are written in one D1 batch. API tests cover detail and revision updates. CI run #637 passed for commit `e400c021` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests).
- [x] Added audited cancellation for draft Central Agent plans. Cancellation is creator/owner/admin scoped, only applies to draft status, increments the revision conditionally, and records an audit event; regression tests cover the guarded cancellation path. CI run #647 passed for commit `cf760b5e` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). No task execution is triggered by draft cancellation.
- [x] Connected Central Agent plan approval to the owner-only approval workflow. `central_agent.plan.execute` is an approval-gated action; requesting approval moves a draft plan to `pending_approval`, and the owner's approved/rejected decision updates the plan state and audit trail. Policy and API tests cover the gate and state synchronization. CI run #672 passed for commit `14251e24` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). Approval does not execute the plan; task delegation and execution remain disabled.
- [x] Automated UI integrity validation runs in GitHub Actions; CI run #448 (push) and #449 (pull request) passed for commit `6211e1d7`, including TypeScript, browser JavaScript syntax, duplicate/missing HTML ID checks, SQLite migration validation, and unit tests.
- [x] Automation schedule configuration validation and interval form added; CI run #461 passed for commit `1e6eb4bc` (TypeScript, JavaScript syntax, UI integrity, SQLite migrations, and unit tests). Schedules remain paused and no scheduler/action runtime is enabled.
- [x] Tenant-scoped task attempt-history API and authorization tests added; CI run #468 passed for commit `8c6880dc` (TypeScript, JavaScript syntax, UI integrity, SQLite migrations, and unit tests).
- [x] Atomic daily AI request quota reservation helper and boundary tests added; CI run #477 passed for commit `7cea3caf` (TypeScript, JavaScript syntax, UI integrity, SQLite migrations, and unit tests). Provider adapter integration and token accounting remain incomplete.
- [x] Notification unread-count navigation badge and task execution-attempt detail panel added; CI run #496 passed for commit `b16737dd` (TypeScript, JavaScript syntax, UI integrity, SQLite migrations, and unit tests). Notification tenant/read-state API tests are included in this passing run.
- [x] CI migration validator runs every SQL migration against ephemeral SQLite and checks the operational schema.
- [x] Pure orchestration primitives for dependency graph validation/order, bounded retry backoff, lease expiry, and quota guards have unit tests.
- [x] Tenant-scoped milestone list/create/status-update APIs and project milestone UI.
- [x] Tenant-scoped project membership list/upsert/remove APIs with owner/admin authorization and audit records.
- [x] Organization invitation create/list/revoke and authenticated single-use acceptance; tokens are SHA-256 hashed at rest and expire after seven days. Invite delivery remains manual.
- [x] Member directory, role changes, and suspend/reactivate APIs/UI; ownership transfer is not available.
- [x] Agent instruction revision APIs/UI and capability grant/revoke APIs/UI. Capability grants are metadata-only; there is no authenticated agent runtime enforcing them yet.
- [x] Research record create/list with private, project, and organization visibility rules.
- [x] Task artifact create/list with SHA-256 content hash, provenance metadata, task event history, draft-only assignment, and dependency create/remove APIs with cycle checks.
- [x] Conversation participant management, membership-aware message access, and notification creation/read APIs. Participant-management authorization regression tests and project-scope checks passed CI run #504 for commit `4a4ab21d`.
- [x] Centralized CSRF Origin gate for all state-changing API methods (POST/PUT/PATCH/DELETE), with a regression test covering an otherwise-unimplemented route; CI run #512 passed for `1c1f970b`.
- [x] Durable per-organization/member fixed-window rate limiter for authenticated mutation routes (30 writes/minute), fail-closed database behavior, `Retry-After` response, migration schema validation, helper tests, and API-boundary denial test; CI runs #528/#529 passed for `21384524`. Migration 0003 has not been applied to any live D1 database.
- [x] Tenant-scoped automation execution-history API and UI action, with organization ownership checks, bounded result limits, cross-tenant denial test, and browser JavaScript/UI integrity validation; CI run #537 passed for `d1ec1278`. Scheduler and execution workers remain disabled/unimplemented.
- [x] Owner/admin data export request and list APIs; each request creates a high-risk owner-approval record and audit event, with no export execution or file delivery enabled; CI run #544 passed for commit `b897c98f` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests).
- [x] Tenant-scoped historical agent-instruction retrieval endpoint with revision validation and cross-tenant denial tests; CI run #552 passed for commit `12dff14f` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests).
- [x] Analytics, database/task monitoring, incident lifecycle, audit explorer, and AI Offices directory APIs with initial views.
- [x] Owner-only provider/model and MCP server/tool registration surfaces; provider/model records are disabled and free-tier unverified; MCP servers/tools remain disabled and are never executed.
- [x] Manual UI integrity check on the current branch: 262 unique HTML IDs, 229 unique JavaScript ID references, zero missing references.
- [x] CI runs #298/#299 passed for `024cf03e`; #300/#302 passed for checklist commit `7b2bcbcc`; #303 passed for `293b85a7` with HTTP API boundary tests; #314 passed for `ccbd14bb` with security-header assertions; #316/#317 passed for role-restricted navigation at `dc5576f8`; #320 passed for security-header/checklist code at `1175bbc7`; #328 passed for `165ab15f` with 37 unit/API tests including tenant-scoped analytics and monitoring query checks; #335 passed for `d47c4f6f` with 38 tests including project-membership list filtering across five APIs; #344 passed for `06c70fd5` with 39 tests including direct task artifact denial for non-members; #355 passed for `0980da92` with 40 tests including denial of milestone reads for non-members; #370 passed for `611879c0` with 42 tests including project-viewer write denial and task-creation membership checks; #381 passed for `748ba440` with 44 tests including project knowledge revision privacy; #404 passed for `eb004f21` with 46 tests after project-scoped Shared Brain create/search UI/API changes; #423 passed for `24f2f8fa` with 48 tests including project-aware conversation list filtering; #428 passed for `2ab255a6` with all checks and 48 tests after restoring organization owner/admin access across project-scoped lists; #433 passed for `68f2b41d` with the updated 263-ID/230-reference UI integrity evidence; #437 passed for the current checklist commit `6cc3092c`. Checks cover TypeScript, browser JavaScript syntax, SQLite migration validation, and unit tests.
- [ ] Browser/E2E tests, request-level API integration tests, tenant-isolation tests, accessibility checks, and mobile-device testing remain unverified.
- [ ] Database migrations have not been applied to an actual D1 database.
- [ ] No task execution consumer or task executor is configured; the maintenance handler is feature-gated and its hourly cron exists only in the template. AI plan generation and delegation runtime, AI provider invocation adapter, automation scheduler/executor, MCP execution runtime, data export/retention worker, and automated alert delivery remain incomplete.
- [ ] Security review, deployment review, and production release checks are not complete. The threat model is a draft, not approval.
- [ ] Cloudflare provisioning and staging writes require explicit approval; production changes, merge, and deployment remain prohibited without separate explicit approval.
- [ ] The repository has no committed dependency lockfile; reproducible dependency installation remains open.

- [x] Added a template-only hourly Cron Trigger for the existing task-lease/retry maintenance handler and explicitly set `TASK_MAINTENANCE_ENABLED=false` in the template. No Cloudflare configuration was deployed or changed; runtime remains disabled pending owner-approved infrastructure and migration verification.

- [x] Template-only task maintenance configuration verified by GitHub Actions Verify run #647 for commit `cf760b5e1f61395ac001fae295d75793a3918574`. TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests all passed. This validates repository checks only; it does not verify a deployed Cron Trigger, live D1 migrations, or task execution.
- [x] Added migration `0005_automation_schedule_ticks.sql` and an idempotent scheduler that creates one pending `automation_runs` record per active schedule automation and UTC interval bucket, with a unique tick ledger and audit event. It rejects invalid trigger configs, skips not-yet-due automations, and never executes actions. `AUTOMATION_SCHEDULER_ENABLED` defaults off; the template cron is every 15 minutes and both scheduler gates are false. CI run #741 passed for commit `b0f073da` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). No D1 migration or Cron Trigger has been deployed.
- [x] Added scheduled-handler regression coverage proving the automation scheduler does not run without its explicit flag and can run independently from task maintenance when enabled. CI run #746 passed for commit `2478c85f` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). The test uses an empty schedule result; no actual automation run was written.

- [x] Added an idempotent scheduled-automation tick producer. The gated scheduler scans up to 250 active interval automations, validates bounded schedule configuration, deduplicates each UTC interval bucket in migration `0005_automation_schedule_ticks.sql`, and creates pending automation-run plus audit records in a D1 batch. It does not execute automation actions. CI Verify run #735 passed for commit `7c5452c8` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests).
- [x] Updated the template-only Cron Trigger to every 15 minutes and added `AUTOMATION_SCHEDULER_ENABLED=false`. This is configuration documentation only; no Cloudflare Worker, Cron Trigger, or D1 resource was deployed or changed.
- [ ] Automation action execution, per-action permission checks, and end-to-end delivery remain incomplete. Durable run claim/lease/heartbeat/completion/failure/retry/recovery primitives, a default-off recovery cron hook, and an authorized pending-run cancellation API now exist; no action handler is invoked.

- [x] Hardened the automation scheduler scan to join organizations and exclude non-active organizations before creating schedule ticks; regression test asserts the actual scan SQL includes the active-organization predicate. GitHub Actions Verify run #755 passed for commit `9b259be3b04815e5ebca3bcd84161194990508c8` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). This is repository-level verification only; scheduler remains feature-gated off and no D1/Cron deployment or automation action execution occurred.

- [x] Added an API regression test proving automation-run cancellation lookup is tenant-scoped and restricted to `pending` runs; a foreign-tenant, unknown, or already-started run is not mutated and returns not found. GitHub Actions Verify run #798 passed for commit `bfbb8b8d20c28379468465f255a10198a8d05928`.
- [x] Added an authorized tenant-scoped `POST /api/automations/:automationId/runs/:runId/cancel` endpoint. It requires `automation.manage`, verifies that the pending run belongs to the requested automation and active organization, and records the cancellation plus audit event without invoking an action. API regression test verifies the authorized path and tenant scope. GitHub Actions Verify run #794 passed for commit `863bd269b0e09c3648e4f42241ce13a28a605eba` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests).
- [x] Added the explicit `AUTOMATION_RUN_RECOVERY_ENABLED=false` template variable so the expired-run recovery cron path remains disabled unless an owner deliberately enables it after review. GitHub Actions Verify run #800 passed for commit `be1f40bc213adabec15432164c83ad7e3695c6f1`. Template only; no deployed Worker, Cron Trigger, or D1 configuration was changed.
- [x] Added migration `0006_automation_run_leases.sql` plus tenant-scoped automation run claim, heartbeat, completion, bounded failure/retry, and expired-lease recovery primitives. Claims require active automation and active organization, write attempt/audit records, and use lease tokens; recovery abandons expired attempts and returns runs to bounded retry or terminal failure. Added a separately gated `AUTOMATION_RUN_RECOVERY_ENABLED` cron path and template default `false`. GitHub Actions Verify run #777 passed for commit `856f4edfc1963f2b1868d2705a788a28725d6bde` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). This is repository verification only: no action execution, D1 deployment, or Cron configuration change occurred.
- [x] Hardened task claiming to require an active organization and, when assigned, an active same-organization agent. The claim now fails closed unless the task attempt and task event are both written in the same D1 batch; regression coverage verifies these gates. GitHub Actions Verify #803 passed for source commit `c59e7195c638497a7f332311d33d772fa60abc9c`; Verify #804 passed for test commit `086120fa9157751b71a221d46366d6b065d72119` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). Repository verification only; no D1 migration, worker, or deployment was activated.
- [x] Hardened task lifecycle transitions so lease heartbeat, start, completion, and failure only report success when all required D1 records are updated; dependent SQL writes are gated by the preceding update count. Added regression coverage for incomplete task/attempt/event updates. GitHub Actions Verify #811 passed for the latest implementation commit `8068cf2c2ab20ccb5507f7bfb23a78e58ab4a768` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). This is repository-level verification only; it does not enable task execution or validate live D1.
- [x] Strengthened task lifecycle regression tests to assert SQL-level gating (`changes() = 1`) for attempt/event updates during start, completion, and failure transitions. GitHub Actions Verify #816 passed for commit `d205c673c4a59f9b52e4c1eb66976eafbaf129f2` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests).
- [x] Hardened automation run heartbeat, completion, and failure transitions so attempt updates are a prerequisite for corresponding run updates (`changes() = 1`); helper return values now require both lifecycle records to report successful changes. Added regression tests for incomplete attempt transitions and aligned D1 mocks with change metadata. GitHub Actions Verify #823 passed for commit `8325d4b59e16767ecf76223d07b1170ead539a1b` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). This remains repository-level verification only; automation action execution and live D1 verification remain blocked.
- [x] Recorded the verified automation run lifecycle guards and regression evidence. GitHub Actions Verify #824 passed for checklist commit `fa754b6b990d45b03e74c2c008fb35a906c74ba0`; all repository checks passed (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). No staging or production resources were changed.
- [x] Verified the automation lifecycle checklist evidence update. GitHub Actions Verify #826 passed for commit `cffdc317b3f231ff25d9ec06e1973990db67ba99`; TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests passed. This does not verify live D1 or production runtime behavior.
- [x] Added authorization regression coverage confirming that owner approval cannot bypass a role's own permission set, MCP remains denied while its tool switch is disabled even with an approval record, and an admin approver cannot satisfy owner-only approval. GitHub Actions Verify #830 passed for commit `546738d8e93bdf56c279c7f648e31760968c9925` (TypeScript, browser JavaScript syntax, UI integrity, SQLite migration validation, and unit tests). External execution remains disabled.
- [x] Hardened task and automation worker claims against partial D1 batches: dependent attempt/event/audit inserts are gated on preceding writes, incomplete claims delete partial attempt records and return the leased row to its prior pending/queued state, decrement the attempt counter, clear lease metadata, and restore initial `started_at` metadata. Added regression coverage for missing attempt/event/audit writes and rollback metadata restoration. CI Verify #838/#839 passed for claim rollback, and CI #845 passed for the latest metadata-restoration assertions (TypeScript, browser JS syntax, UI integrity, SQLite migration validation, and unit tests). No live D1 changes were made.
- [x] Added a feature-gated retention cleanup worker for explicitly configured `notifications` and `metric_snapshots` only. It verifies active organization scope, enforces a runtime record-type allowlist and 1–3650 day retention bounds, limits each delete to 500 rows, writes a tenant-scoped audit record before deletion, gates deletion on that audit record, and finalizes the audit metadata with the actual delete count. Added tests for allowlisting, bounded deletion, invalid policies, inactive organizations, and the no-audit/no-delete path. `DATA_RETENTION_ENABLED` is false by default in the template. CI Verify #873 passed (TypeScript, browser JS syntax, UI integrity, SQLite migration validation, and unit tests). This is code-level verification only; no live database cleanup has run. Export generation, retention policy administration UX, and broader retention categories remain open.
- [x] Added owner-only retention policy API endpoints to list, upsert, and remove allowlisted `notifications` and `metric_snapshots` policies. Writes require same-origin JSON, bounded request size, strict exact-field validation, 1–3650 day limits, the existing member write rate limiter, tenant-scoped D1 writes, and audit events. Added API tests for list scoping, owner-only authorization, upsert, invalid record types, and audited removal. CI Verify #887 and #891 passed for the implementation and authorization tests. No live retention policy has been written and the cleanup feature flag remains false.
- [x] Added the first bounded Task Engine consumer for the explicit `artifact.create_text` action only. Central Agent plans now validate and persist this typed action; claims require active organization, active same-tenant assigned agent, and explicit `task.artifact.create_text` capability. The scheduled consumer is guarded by `TASK_EXECUTION_ENABLED=false`, creates tenant-scoped artifacts with SHA-256 provenance and a unique task-scoped idempotency key, and uses fresh timestamps for lease enforcement and lifecycle completion. Arbitrary commands, network requests, AI provider calls, and MCP are not executed. Regression tests cover successful artifact creation, rejection of malformed/unsafe payloads, bounded work, and plan-to-queue action persistence. CI Verify #936 and #937 passed for commit `dc69f7941cfa8c9f962a5855ab3220e897dd5d48` (TypeScript, browser JS syntax, UI integrity, SQLite migration validation, and unit tests). This is repository-level verification only; migration 0007 has not been applied to D1, worker/Cron is not deployed, and the feature flag remains false.
- [x] Added a versioned, strict allowlist for typed Central Agent task actions. `artifact.create_text` is the only executable action; manual tasks remain non-executable, unknown fields and arbitrary shell/network action types are rejected, and the action is persisted only after owner approval. CI Verify #936/#937 passed for commit `dc69f7941cfa8c9f962a5855ab3220e897dd5d48`.


- [x] Added a provider-neutral, pure fail-closed execution preflight gate and six regression tests covering default-off behavior, explicit enablement, kill-switch precedence, provider/model/credential/adapter eligibility, paid/unverified model denial, output bounds, daily quota, and budget checks. The gate performs no credential access, quota reservation, adapter invocation, or network request and is not wired to any runtime route or scheduler. Verify run for commit `eb3b8682fd1a713ed6a3fa4e42e18104134c893d` passed TypeScript and all **165 tests across 15 files**; Repository Security (secret scanning and dependency audit) also passed. Cloudflare Workers Builds failed separately and remains an infrastructure/configuration blocker. This does not complete live kill-switch enforcement, atomic quota/budget reservation, provider invocation, or production readiness.

- [ ] Resolve Cloudflare Workers Builds safely. Read-only inspection on 2026-12-05 found the connected build branch still points to a legacy-named foundation branch, the repo contains only the example Wrangler config (no actual `wrangler.jsonc`/`wrangler.toml`), and the deployed Worker D1 binding points to a legacy-named database reported with zero tables. Agent Lee has been asked to inspect the intended canonical branch/config and preview isolation. Do not bind previews to production D1, create/rename/migrate resources, or change Cloudflare settings without owner approval.
