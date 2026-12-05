# Implementation checklist

Status key: [x] implemented and verified in source, automated checks, or Cloudflare configuration; [~] deployed/configured but owner-session runtime verification remains; [ ] not yet verified.

## Scope boundary — release blocker

- [x] Command Center ownership is defined as the ecosystem portfolio directory, resource navigation, provider connection metadata, read-only provider inventory, connection health, and diagnostics for the Command Center itself.
- [x] `XuQ-Official-Organization/auXQent-AI-Office` is a separate peer AI Operations workspace with its own implementation and runtime. The Command Center retains its existing implementations of overlapping modules; neither repository is to have features or migrations removed merely to force exclusive ownership. Data ownership, side-effect authority, and cross-app navigation must be reconciled per domain before any integration.
- [x] Provider catalog entries now list only resource types implemented by their read-only adapters: GitHub organization/repository; Cloudflare Worker/D1; Supabase organization/project; Vercel team/user/project.
- [x] Complete the Command Center AI Operations source/build/test preservation inventory for this branch; compare against `main` confirms 96 changed paths and **zero deleted or renamed files**. The full module evidence is recorded below; no feature was removed solely because AI Office has an equivalent.
- [x] Document the interim cross-application integration map, preserve both applications' modules, define navigation-only interim links, and prohibit direct database sharing, implicit mutable synchronization, shared credentials, and duplicate execution in `docs/CROSS-APP-INTEGRATION-MAP.md`.
- [ ] Obtain owner-approved final domain ownership decisions and implement the versioned service-to-service contract, tenant mapping, contract tests, and any approved read-only cross-app status views.
- [x] Keep AI Office as a separate application and preserve its existing features; the Command Center remains a peer repository and no cross-repository feature move was performed.
- [x] Verify the existing Command Center AI Operations modules remain represented by source services, UI navigation/views, regression-test files, and migration foundations on the verified branch. This is source/build/test-preservation verification, not a claim that every runtime integration or execution path is production-ready.

### Command Center AI Operations preservation inventory — 2026-12-05

The following source inventory was checked against the active PR branch. Every row has a domain service, a user-facing view/route, a corresponding regression-test file, and its schema foundation. The latest branch-head CI, Repository Security, and Production build artifact workflows all completed successfully.

| Domain | Migration foundation | Service/source | UI view | Regression tests |
|---|---|---|---|---|
| AI Workforce | `0009_ai_workforce.sql` | `src/operations/agent-service.ts` | `workforce` | `tests/ai-workforce.test.mjs` |
| Central Agent | `0016_central_agent_control_plane.sql` | `src/operations/central-agent-service.ts` | `central-agent` | `tests/central-agent.test.mjs` |
| Orchestrator | `0012_orchestration_plans.sql` | `src/operations/orchestration-service.ts` | `orchestrator` | `tests/orchestration.test.mjs` |
| Task Engine | `0008_task_engine.sql`, `0011_task_run_lifecycle.sql`, `0015_task_templates_comments.sql` | `src/operations/task-service.ts`, `src/operations/task-enhancements-service.ts` | `tasks` | `tests/task-engine.test.mjs`, `tests/task-enhancements.test.mjs`, `tests/task-filters.test.mjs` |
| AI Offices | `0017_ai_offices.sql` | `src/operations/ai-office-service.ts` | `ai-offices` | `tests/ai-offices.test.mjs` |
| Messenger | `0018_messenger.sql` | `src/operations/messenger-service.ts` | `messenger` | `tests/messenger.test.mjs` |
| Knowledge | `0010_knowledge_library.sql` | `src/operations/knowledge-service.ts` | `knowledge` | `tests/knowledge.test.mjs` |
| Automation | `0019_automation_planning.sql` | `src/operations/automation-service.ts` | `automation` | `tests/automation.test.mjs` |
| AI Providers | `0020_ai_provider_control_plane.sql` | `src/ai/providers/registry.ts`, `src/ai/providers/service.ts` | `ai-providers` | `tests/ai-providers.test.mjs` |
| MCP | `0021_mcp_registry.sql` | `src/operations/mcp-registry-service.ts` | `mcp` | `tests/mcp-registry.test.mjs` |
| Analytics | `0014_analytics_snapshots.sql` | `src/operations/analytics-service.ts`, `src/operations/analytics-snapshot-service.ts` | `analytics` | `tests/analytics.test.mjs` |
| Monitoring | `0013_monitoring_incidents.sql` | `src/operations/monitoring-service.ts`, `src/operations/monitoring-incident-service.ts` | `monitoring` | `tests/monitoring.test.mjs` |
| Administration | `0022_administration_control_plane.sql` | `src/operations/admin-service.ts` | `admin` | `tests/admin-control-plane.test.mjs`, `tests/administration.test.mjs` |
| Security | `0023_api_rate_limiting.sql` plus request/action policy modules | `src/security/request-guards.ts`, `src/security/rate-limit.ts`, `src/operations/action-policy.ts`, `src/operations/action-execution-gate.ts` | Shared API/security boundary and approval controls | `tests/security-governance.test.mjs`, `tests/rate-limit.test.mjs`, `tests/action-policy.test.mjs`, `tests/action-execution-gate.test.mjs` |

**Boundary of this verification:** the inventory proves that these modules remain present in the Command Center source tree and are included in the branch's automated verification surface. It does not prove live provider authorization, production migration application, end-to-end cross-app integration, or that deferred agent/automation/MCP execution is enabled. Those remain separately gated.

## Product identity and experience
- [x] Official product name standardized as **XûQ Central Command Center** in browser title, visible interface, backup filename, Worker metadata, and README.
- [x] Official product, Worker, D1, package, and production URL naming aligned with XûQ Central Command Center.
- [x] Premium dark visual system with accessible contrast, responsive layouts, and a light theme.
- [x] Desktop navigation and Android-friendly mobile navigation.
- [x] Workspace overview metrics for projects, shortcuts, favorites, and recent activity.
- [x] Portfolio composition and lifecycle counts derived from the canonical workspace records.
- [x] Operations Center reads authenticated application, D1, portfolio, and hierarchy-integrity diagnostics.
- [x] Operations diagnostics are owner-scoped and can be refreshed manually.
- [x] Workspace type and lifecycle filters work alongside search, favorites, recent links, and resource categories.
- [x] Pinned shortcuts populated from favorites.
- [x] Keyboard search shortcuts and clear workspace hierarchy.
- [x] UI source modules synchronized and protected by regression tests.
- [x] Resource category filtering reuses the existing shortcut registry rather than duplicating destination records.
- [x] Resource records store category, environment (production/staging/development/administration/documentation/other), provider, description, and favorite metadata.
- [x] Resource environment filters and provider labels are integrated into create, edit, search, and backup import/export.

## Expandable portfolio foundation
- [x] Workspace records support business, project/website, and system types.
- [x] New owner accounts receive a structured XûQ / CheckmaîtréX starter hierarchy with collision-safe owner-specific IDs.
- [x] Parent-child workspace relationships are owner-scoped and protected against self-parenting and hierarchy loops.
- [x] Parent picker excludes the current workspace and all descendants.
- [x] Workspace deletion is blocked until child workspaces are moved or deleted, preventing accidental hierarchy detachment.
- [x] Workspace lifecycle states: active, paused, archived.
- [x] Workspace hierarchy renders recursively at arbitrary depth with nested visual grouping.
- [x] Parent collapse controls hide and reveal the full descendant branch; expanded state is persisted locally.
- [x] Search and resource filters retain matching workspaces together with their ancestor path.
- [x] Hierarchy labels, child counts, and lifecycle status indicators are shown.
- [x] Existing flat projects default to the `project` type and remain compatible.
- [ ] Owner-session browser verification of hierarchy creation, editing, recursive collapse, Operations Center refresh, and mobile interaction.
- [x] Owner selected direct production migration without staging; migrations 0002 and 0003 applied and verified in production, including schema, indexes, record counts, foreign-key integrity, and owner-scoped parent integrity.

## GitHub source
- [x] Repository metadata and product scope verified.
- [x] Responsive application shell and project directory.
- [x] Project CRUD, notes, ordering, and starter project seeding.
- [x] Shortcut CRUD, favorites, and ordering.
- [x] Search, recent links, theme preference.
- [x] JSON backup export/import.
- [x] Worker API, D1 schema, and owner-scoped queries.
- [x] Cloudflare Access JWT signature, issuer, expiry, and audience validation.
- [x] Security headers, input validation, and safe link rendering.
- [x] Backup restoration integrity fix and regression tests.
- [x] Reproducible `package-lock.json` committed.
- [x] Compiled Worker bundle and text modules committed under `.generated/`.
- [x] PR #8 redesign merged to `main`.
- [x] PR #16 portfolio expansion merged to `main`.
- [x] PR #15 security workflow correction superseded by the verified main-branch Gitleaks container workflow and closed without merging.
- [x] CI, browser syntax, tests, asset synchronization, and dependency audit passed for the merged release.
- [x] Paid-license Gitleaks Action replaced with the pinned open-source Gitleaks container; the Dependency audit and Secret scanning jobs both passed on the current main workflow.
- [x] Production Worker dry-run build and artifact upload passed.
- [x] Production Worker version 3 uploaded from the verified main-branch build and deployed at 100% traffic.
- [x] Production deployment explicitly preserved ACCESS_AUD, ACCESS_TEAM_DOMAIN, APP_NAME, and D1 DB bindings.
- [x] Wrangler config records the account ID and keep_vars=true for future dashboard-variable preservation.

## Unified provider integration foundation
- [x] Provider-neutral D1 tables for provider connections, resource inventory, synchronization state, and append-only audit events are defined in migration 0004.
- [x] Database triggers reject resource/workspace/connection and synchronization/connection owner mismatches.
- [x] Provider adapter and normalized resource discovery contracts are defined without exposing credentials to browser code.
- [x] Provider catalog advertises only implemented resource types; unsupported branches, resources, and product capabilities are not presented as live integrations.
- [x] Cloudflare and Supabase are marked `read_only` with server-side encrypted API-token adapters; GitHub is marked `read_only` with its server-side App installation adapter; live App setup and owner-session verification remain pending; Vercel is now `read_only` for team/personal-account/project inventory through API-token authorization.
- [x] Authenticated read APIs expose provider catalog, owner-scoped connection metadata, resource inventory, sync state, and audit event summaries.
- [x] Resource inventory API supports owner-scoped filters and bounded pagination.
- [x] Connection and audit read APIs omit credential references and sensitive audit detail payloads.
- [x] Resource inventory responses omit raw provider metadata JSON and reject non-HTTPS or credential-bearing provider URLs.
- [x] Desktop and Android navigation expose the Integrations view.
- [x] Integrations view displays provider catalog, account connection state, resource inventory, sync state, and recent audit summaries.
- [x] Global search filters provider, connection, resource, sync, and audit inventory entries.
- [x] Browser JavaScript and CSS source modules remain synchronized with served public assets.
- [x] CI typecheck, the automated test suite, browser syntax, whitespace validation, Worker build, dependency audit, and secret scanning passed for the verified PR head.
- [x] GitHub read-only adapter implements organization health checks and normalized organization/repository discovery with bounded pagination, safe error mapping, and read-only capabilities.
- [x] GitHub adapter tests cover health, organization metadata, repository pagination, unsupported resource types, invalid cursors, authorization failures, and secret non-disclosure.
- [x] GitHub App JWT signing supports RS256 and both PKCS#8 and GitHub's PKCS#1 private-key PEM formats; JWT lifetime and clock skew are bounded.
- [x] GitHub App installation-token minting uses the short-lived App JWT, validates installation IDs and token responses, and returns token material only to trusted Worker callers.
- [x] GitHub App authentication tests verify JWT signatures, private-key formats, token endpoint requests, and safe failure handling.
- [x] GitHub App installation start/callback flow binds a ten-minute one-time state to the authenticated owner; only verified installations of the configured App and Organization accounts are accepted.
- [x] GitHub installation IDs are stored only inside the encrypted credential vault; short-lived installation tokens are minted on demand and kept in Worker memory.
- [x] GitHub read-only health checks and organization/repository discovery are wired through the owner-scoped provider connection routes.
- [x] GitHub connect, health-check, organization/repository discovery, and local disconnect controls are available in the Integrations view.
- [ ] Configure GitHub App slug, App ID, private key, Setup URL, minimum read-only permissions, D1 migrations 0004–0007, and the Worker encryption secret only after explicit owner approval; then verify a real owner installation end to end.
- [x] Cloudflare adapter implements the provider-neutral contract for health checks and read-only resource discovery.
- [x] Cloudflare API token verification checks active token status and returns only bounded account metadata.
- [x] Cloudflare connection UI masks token input, verifies accessible accounts, and keeps the token only in transient page memory until connection or dialog close.
- [x] Shared same-origin JSON guard runs before all state-changing API route handling, including workspace CRUD, backup import, approvals, and provider actions.
- [x] Shared request guard enforces a streaming 1 MiB body cap and rejects invalid/oversized Content-Length declarations before route-specific parsing.
- [x] Strict guard behavior is unit-tested for exact Origin matching, JSON media type parameters, missing/cross-origin Origin, and JSONP/malformed media-type rejection.
- [x] All state-changing JSON bodies are bounded to 1 MiB before route processing; tests verify size rejection and that the request body remains available to the route handler.
- [x] Provider endpoints that parse request bodies use bounded JSON parsing; body-size enforcement remains route-specific.
- [x] Cloudflare credentials are encrypted by the Worker vault; connection responses and inventory APIs do not return token material.
- [x] Cloudflare read-only discovery normalizes Workers and D1 metadata, uses bounded pagination, resumes partial sync cursors, and upserts inventory idempotently.
- [x] Cloudflare discovery rejects malformed, zero, and out-of-range cursors before making provider requests.
- [x] Cloudflare connection health checks and discovery operations append redacted audit summaries.
- [x] Cloudflare disconnect removes the locally encrypted credential, preserves the connection record as disconnected, and records that upstream token revocation was not performed.
- [ ] Activate Cloudflare connection storage only after migration 0005 and the Worker encryption secret are approved and configured.
- [ ] Verify a real Cloudflare account connection and Workers/D1 discovery using an owner-controlled test account and approved non-production setup.
- [ ] Owner-session browser verification of the Integrations view and mobile inventory layout.
- [x] Server-side AES-256-GCM credential vault primitives use a fresh 96-bit IV, authenticated owner/connection context, and a 128-bit authentication tag.
- [x] Credential payload size is bounded; invalid keys, records, and authentication failures return generic errors without exposing payloads.
- [x] D1 migration 0005 stores ciphertext, IV, algorithm, and key version only; owner-linkage and credential-reference triggers are defined.
- [x] Credential store/delete service operations are owner-scoped and append redacted audit summaries without logging credential payloads.
- [x] Runtime AES-GCM tests verify encrypt/decrypt round-trip, fresh IVs, tamper rejection, owner/connection substitution rejection, missing-key failure, and payload size limits.
- [x] Credential encryption key is defined as an optional Worker-only secret binding and is absent from browser assets and API responses.
- [ ] Configure the Worker encryption secret only after explicit owner approval; no secret has been created or changed.
- [ ] Exercise encrypted credential round-trip and key-rotation procedures in an approved non-production environment.
- [~] GitHub App authorization and read-only discovery code is implemented; live setup and owner-session verification remain pending.
- [x] Supabase Management API PAT verification uses the official organizations endpoint and returns bounded organization metadata only.
- [x] Supabase adapter implements owner-scoped health checks and read-only organization/project discovery with bounded offset pagination and safe normalized metadata.
- [x] Supabase credentials use the existing server-side AES-256-GCM vault; connect, health check, discovery, and local disconnect are wired through owner-scoped routes.
- [x] Integrations view exposes Supabase connection and organization/project discovery controls.
- [ ] Verify a real Supabase PAT with only Organizations Read and Organization Projects Read permissions after explicit owner approval of the vault secret and D1 migrations.
- [x] Implement Vercel API-token verification, encrypted owner-scoped connection storage, health checks, and read-only team/personal-account/project discovery with bounded pagination.
- [ ] Implement Vercel OAuth authorization-code flow and refresh-token lifecycle; current connection uses manually supplied Vercel access tokens.
- [ ] Complete live GitHub, Supabase, and Vercel owner-session verification; implement Vercel OAuth and refresh-token lifecycle; then verify scheduled synchronization and pagination against real connected accounts.
- [x] Pure central action-policy engine validates owner isolation, active connection, granted capability, action/target-bound approval, approval expiry, and one-time approval consumption state.
- [x] Independent hard gates exist for staging writes, production writes, external execution, and paid AI; each non-read action still requires explicit approval.
- [x] D1 migration 0006 defines owner-scoped approval requests and append-only approval event history.
- [x] Database triggers enforce immutable approval identity, valid approval state transitions, and append-only event history.
- [x] Approval service creates bounded requests, restricts decisions to the authenticated owner, retrieves exact-match unconsumed approvals, and consumes them with a conditional replay-safe update.
- [x] Owner-scoped approval request, review, and history APIs are exposed with same-origin protections.
- [x] Approval Center UI is available on desktop and Android with request creation, pending review, approve/reject actions, and append-only history display.
- [ ] Wire approval retrieval, policy evaluation, and atomic consumption into every sensitive provider mutation and external/internal execution path. Routine owner-scoped workspace metadata CRUD remains separately protected by Access, CSRF, ownership, validation, and audit controls.
- [ ] Route every future provider/internal mutation through the central action-policy gate; no provider mutation endpoint is enabled yet.
- [ ] Provider-specific resource detail and central operations actions, guarded by capability and risk policy.
- [ ] Apply migrations 0004 through 0014 to production only after explicit owner approval, Worker secret readiness review, and release review.

## Task Engine foundation
- [x] D1 migration 0008 defines owner-scoped tasks, dependencies, task-run records, and append-only task events.
- [x] Database triggers enforce workspace, dependency, event, and task-run owner integrity; task events reject update and delete operations.
- [x] Task service implements owner-scoped create/list/update, bounded fields, status-transition policy, dependency cycle detection, and append-only activity events.
- [x] Authenticated Task Engine APIs expose task list/create/update, dependency creation, and task activity history.
- [x] Task Engine UI provides a dedicated navigation view, task creation, workspace association, priority, due date, status transitions, search, and activity history.
- [x] Task Engine automated tests cover schema constraints, owner integrity, status transitions, API wiring, and no implicit execution.
- [x] Dependency management UI supports listing blockers and adding dependencies from task cards.
- [x] Reusable task templates preserve canonical task title, description, priority, and bounded due-date offsets; templates can create new tasks without duplicating task storage.
- [x] Task comment threads support bounded owner-scoped append-only comments and activity events; cascade cleanup remains safe when a parent task is deleted.
- [x] Task Engine UI exposes template save/create/delete and comment add/read controls with responsive layouts and source-asset regression tests.
- [x] Task Engine supports combined status, priority, due-date (overdue/upcoming/none), assignment, workspace, and search filters with responsive Android controls and source-sync regression tests.
- [ ] Cross-module notifications and additional context links remain incomplete.
- [x] Agent assignment is integrated with the AI Workforce registry; Task Engine cards can propose and update owner-scoped assignments.
- [x] Manual task-run records, status transitions, idempotency, and append-only run events are implemented; this records manual work only and does not execute agents or automations.
- [ ] Agent/automation execution-run lifecycle with provider authorization, central action policy, and one-time approval consumption.
- [ ] Apply migration 0008 to production only after explicit owner approval and release review.

## AI Workforce foundation
- [x] D1 migration 0009 defines owner-scoped agent profiles, task assignments, and append-only workforce events.
- [x] Database triggers enforce agent/task/assignment owner integrity, immutable owner identity, assignment status transitions, and Task Engine assignment linkage.
- [x] Agent registry service supports owner-scoped profile creation, listing, and safe status lifecycle.
- [x] Assignment service supports available-agent checks, one open assignment per task, status lifecycle, and append-only event history.
- [x] Authenticated APIs expose agent profiles, assignments, and workforce events.
- [x] AI Workforce UI provides profile registration, capability metadata, status controls, assignment history, and activity view.
- [x] Task Engine cards can propose and update agent assignments through the shared assignment APIs.
- [ ] Provider authorization, model routing, agent execution runtime, budgets, evaluation, and observability.
- [ ] Wire any future agent execution to the central action policy and exact-target one-time approval gate; no model calls or agent execution are enabled.
- [ ] Apply migration 0009 to production only after explicit owner approval and release review.

## Knowledge foundation
- [x] D1 migration 0010 defines owner-scoped knowledge documents, immutable version history, and append-only activity events.
- [x] Database triggers enforce document/version/event ownership and immutable version/event history.
- [x] Knowledge service supports bounded document create/list/read/update, version history, activity history, tags, and safe HTTPS references.
- [x] Knowledge publication lifecycle validates draft, published, and archived transitions.
- [x] Authenticated Knowledge APIs and responsive UI support document management and version review.
- [x] Automated tests cover schema constraints, status transitions, HTTPS validation, owner-scoped APIs, and no automatic source fetching.
- [ ] Full-text indexing, collections, semantic retrieval, and approved provider-backed knowledge ingestion.
- [ ] Apply migration 0010 to production only after explicit owner approval and release review.

## Orchestrator planning foundation
- [x] D1 migration 0012 defines owner-scoped orchestration plans, ordered references to existing tasks, and append-only plan events.
- [x] Database triggers enforce owner integrity, immutable plan/step identity, append-only event history, and valid plan status transitions.
- [x] Orchestrator service composes existing Task Engine tasks without creating duplicate task records.
- [x] Readiness validation checks internal dependency order and requires external blockers to be completed.
- [x] Completion requires every task in the plan to be completed.
- [x] Authenticated APIs expose plan listing, creation, status changes, and event history.
- [x] Responsive Orchestrator UI supports ordered task selection, plan review, and lifecycle controls.
- [ ] Agent dispatch, automation execution, provider actions, and approval-gated orchestration remain disabled.
- [ ] Apply migration 0012 to production only after explicit owner approval and release review.

## Analytics foundation
- [x] Owner-scoped read model aggregates canonical Task Engine, AI Workforce, Knowledge, Orchestrator, provider connection, resource inventory, and recent activity records.
- [x] Analytics exposes task status/priority, overdue task counts, agent/knowledge/plan/run status, provider connection/resource counts, and seven-day activity totals.
- [x] Read-only authenticated API and responsive Analytics dashboard support refresh and search without duplicating operational records.
- [x] Automated tests verify owner-scoped source queries, read-only behavior, API wiring, and UI controls.
- [x] Owner-scoped immutable Analytics snapshots capture canonical cross-module metrics and provide bounded 90-record history.
- [x] Analytics UI supports manual snapshot capture and comparison with the previous snapshot.
- [ ] Apply migration 0014 to production only after explicit owner approval and release review.
- [ ] Custom reporting, exports, and scheduled analytics remain incomplete.

## Monitoring foundation
- [x] Owner-scoped health read model checks provider reauthorization/degraded states, failed/stale syncs, failed task runs, overdue tasks, and failed audit actions.
- [x] Intentional provider disconnections are excluded from warning counts.
- [x] Monitoring API returns bounded status and redacted issue summaries without exposing provider error payloads.
- [x] Responsive Monitoring dashboard supports health status, issue counts, and manual refresh.
- [x] Persistent incident evaluation creates or refreshes owner-scoped incidents, preserves acknowledgements, and resolves signals that clear.
- [x] Incident lifecycle supports acknowledgement, resolution, and append-only event history with concurrency-safe transitions.
- [x] Responsive Monitoring UI supports incident evaluation, status actions, and per-incident history.
- [ ] Apply migration 0013 to production only after explicit owner approval and release review.
- [x] Automated tests verify owner-scoped read-only queries, API wiring, and safe UI summaries.
- [ ] Persisted incident lifecycle, alert routing, notification channels, and scheduled health probes remain incomplete.

## Central Agent and AI Offices
- [x] Define the Central Agent's owner-scoped identity and immutable manual-only operating boundaries.
- [x] Implement bounded, idempotent task intake that atomically creates canonical Task Engine tasks and append-only intake events.
- [x] Assemble owner-scoped read-only context from Task Engine, AI Workforce, published Knowledge, and Orchestrator records.
- [x] Implement owner-scoped AI Office workspaces with explicit responsibilities, immutable manual-only mode, and lifecycle controls.
- [x] Implement office membership invitations, activation, removal, and re-invitation with validated lifecycle transitions.
- [x] Link canonical Task Engine, Knowledge, and Orchestrator records to offices without duplicating underlying resources.
- [x] Implement cross-office task handoffs with owner checks, status transitions, and append-only activity in both offices.
- [x] Connect Central Agent and AI Offices to canonical Task Engine, Knowledge, Workforce, and Orchestrator records without duplication.
- [ ] Define policy-aware agent delegation contracts and office-level approval checkpoints.
- [ ] Add failure recovery, budgets, notification routing, and cross-office escalation policies.
- [ ] Keep autonomous execution disabled until provider authorization, central policy enforcement, and one-time approval consumption are verified.

## Messenger
- [x] Define owner-scoped conversations, owner/agent participants, immutable messages, read state, and append-only message activity.
- [x] Implement authenticated conversation/message APIs, bounded input validation, reply-target checks, and owner-isolation tests.
- [x] Build responsive desktop and Android inbox/thread views with unread counts and read-state updates.
- [x] Link conversations to canonical Task Engine, AI Office, and Orchestrator records; agent participants reference Workforce profiles.
- [ ] Define retention, export, and owner-controlled archival/deletion policy without violating immutable audit requirements.
- [ ] Add incident context references, notification views, and notification routing.
- [ ] Add real-time delivery only after authorization, reconnect behavior, and delivery guarantees are tested.

## Automation
- [x] Define owner-scoped workflow templates, immutable versions, disabled trigger metadata, and dry-run run history.
- [x] Implement bounded workflow-step planning with 1–25 steps, 100–120,000 ms timeouts, 0–3 retries, idempotency, and cancellation.
- [x] Store step conditions and typed risk classifications in immutable run-plan snapshots; only read steps are marked planned.
- [x] Validate task-update targets, available agent assignments, and Orchestrator plan references against owner-scoped canonical records when workflows and versions are saved and when plans are created; no duplicate task, agent, or plan records are created.
- [ ] Evaluate deterministic conditions and connect approved task/orchestration steps to canonical execution services without duplicate work.
- [ ] Require central risk-policy evaluation and exact-target one-time approval before any provider mutation or external execution.
- [ ] Add schedule reliability, missed-run recovery, notifications, and operational observability.
- [x] Expose owner-scoped workflow, immutable version-history, dry-run planning, run-step inspection, trigger-metadata, status, and cancellation APIs.
- [x] Add responsive Automation workflow editor, version history, dry-run run history, and explicit disabled-execution boundary messaging.
- [x] Validate Automation references against canonical Task Engine, AI Workforce, and Orchestrator records without creating duplicate records.
- [x] Enforce disabled triggers and dry-run-only execution mode at the database layer; no workflow action is executed.

## AI Providers
- [x] Define a provider-neutral configuration-only catalog for OpenAI, Anthropic, Google AI, and Cloudflare Workers AI; provider execution remains disabled.
- [x] Record model capability families, context windows, provider protocols, and explicit configuration-only status.
- [x] Enforce zero paid-AI budget and disabled model execution at the database layer.
- [x] Enforce owner-bound immutable model identities and immutable routing profile definitions.
- [x] Add owner-scoped AES-256-GCM credential storage, credential replacement, revocation, and append-only audit events.
- [x] Implement provider-independent primary/fallback route configuration and a non-executing ordered route preview.
- [x] Create sequential immutable routing profile versions with owner-scoped version numbering and audit events.
- [ ] Add live provider/model discovery, provider health verification, key-version rotation, and least-privilege credential scopes.
- [ ] Implement execution-time routing, fallback policy, timeout handling, and structured provider error mapping after approval gates exist.
- [ ] Add per-provider budgets, usage metering, rate limits, cost visibility, and owner-controlled spending limits.
- [ ] Add model evaluation, prompt/version tracking, quality checks, and regression tests.
- [x] Keep paid AI disabled and enforce zero budget until explicit owner approval and verified budget controls.

## MCP
- [x] Define owner-scoped MCP server, credential, tool metadata, trust, health, transport, and disabled execution policy tables with database integrity guards.
- [x] Implement owner-scoped server registration, HTTPS endpoint validation, local/private IPv4 and IPv6 destination rejection, explicit scope metadata, and lifecycle review APIs.
- [x] Implement server credential encryption with an MCP-specific AES-GCM authenticated context, owner/server binding, redacted audit events, credential rotation, and revocation.
- [x] Implement manually supplied tool metadata registration, bounded JSON object schemas, risk classification, disabled-by-default tool records, and read-only schema preview.
- [x] Align the existing Android-responsive MCP registry interface with authenticated server, credential, review, tool metadata, and preview APIs.
- [x] Ensure server revocation removes stored credentials; all server/tool records remain non-executable.
- [ ] Implement remote health checks and protocol-level tool discovery only after a dedicated SSRF-safe outbound networking design and explicit approval.
- [ ] Enforce tool allowlists, runtime argument validation, data-boundary checks, and risk classification at a future execution boundary.
- [ ] Route every future tool invocation through central policy and exact-target one-time approval consumption.
- [ ] Add sandboxed protocol integration tests and explicit denial tests for unapproved or over-scoped tools.
- [ ] Keep external MCP execution disabled until explicit owner approval and independent security review.

## Administration
- [x] Implement owner-scoped organization profile, timezone, workspace theme/density/date/landing preferences, and in-app notification preferences.
- [x] Define immutable owner/administrator/operator/viewer role permission metadata and protect the owner membership from demotion or deletion.
- [x] Add owner-scoped administrative APIs, responsive Android-friendly settings UI, append-only audit history, and owner-isolation regression tests.
- [ ] Implement an explicit identity invitation and approval workflow before activating additional memberships or delegated administration.
- [ ] Add session/device visibility, access review, export/retention controls, and safe account recovery.
- [ ] Route access-policy changes and privileged administration actions through exact-target approval enforcement.

## Security and governance
- [x] Complete a development threat model covering authentication, authorization, tenant isolation, providers, AI execution, MCP, automation, and data retention gaps.
- [x] Implement and unit-test the shared action-policy and one-time approval execution gate with exact owner/actor/action/target binding, expiry, and replay-safe conditional consumption. Direct behavioral tests cover read bypass, missing/mismatched/expired approvals, successful consumption, and replay/concurrency denial (186 tests pass).
- [ ] Integrate the shared gate into every future sensitive mutation and execution boundary; no provider, AI, or MCP execution route is enabled today.
- [ ] Verify concurrent approval-consumption races and end-to-end denial at each real side-effect boundary before enabling any such operation.
- [x] Add owner-scoped atomic D1 mutation rate limiting with separate credential, approval, Administration, MCP, and Task policies; return HTTP 429 with Retry-After and fail closed if migration 0023 is unavailable.
- [x] Add rate-limit regression tests for owner/window scoping, route policies, retention cleanup, and fail-closed API enforcement.
- [x] Add regression coverage for owner scoping, MCP endpoint SSRF validation, encrypted credential handling, immutable audit records, disabled execution, and secret scanning.
- [ ] Complete explicit CSRF, DOM-XSS, injection, CSP nonce/hash, abuse, and full-route IDOR security testing.
- [x] Run dependency audit and secret scanning in CI; apply CSP and security headers at the Worker boundary.
- [ ] Complete supply-chain provenance review, audit retention, incident response, backup/restore recovery, and security-event monitoring.
- [ ] Complete independent security review and owner-session verification before production release.

## Cloudflare production
- [x] Production D1 database `xuq-central-command-center-db` created in APAC.
- [x] Production D1 migration applied; `projects` and `shortcuts` tables verified.
- [x] Production Worker `xuq-central-command-center` updated with the redesigned application bundle.
- [x] Portfolio expansion Worker version `cd65fa84-8a1c-4fa8-a04b-e661bfb97098` deployed at 100% traffic; deployment ID `976715c1-cb71-4f77-b9ee-b188b2c8bf55`.
- [x] Previous production version `ac63021c-2b45-4e79-8f1d-9ca62b0d9779` superseded by portfolio expansion version 3.
- [x] D1 binding `DB` retained.
- [x] Access issuer domain and application audience retained on the Worker.
- [x] Cloudflare Access self-hosted application and owner-only allow policy retained.
- [x] Workers.dev subdomain enabled; preview URLs disabled.
- [x] Worker observability and invocation logs enabled.
- [x] Worker `APP_NAME` binding now reads **XûQ Central Command Center**.
- [x] Production settings and bindings verified after deployment.
- [x] Production migrations 0002 and 0003 applied; migration history, expected columns/indexes, 8 existing projects, 0 shortcuts, and referential integrity verified.

## Post-release verification
- [~] Production deployment and Access configuration verified through Cloudflare API; owner-authenticated browser verification remains pending.
- [ ] Owner completes Access login from their browser.
- [ ] Confirm production title, styling, and dashboard load in the owner browser.
- [ ] Verify authenticated project and shortcut create/update/delete.
- [ ] Verify owner isolation and that unauthenticated API requests are rejected.
- [ ] Verify export/import round trip in the live app using a disposable backup.
- [ ] Verify mobile layout and static asset delivery in the owner browser.
- [ ] Review live Worker logs after the owner smoke test.

No staging environment was created, per owner direction. No paid AI or external MCP execution was enabled. The portfolio expansion is deployed to production at 100%. Automated CI, dependency audit, build, and Gitleaks scanning pass; owner-session browser smoke tests and live Worker log review remain before the release can be marked fully verified.
