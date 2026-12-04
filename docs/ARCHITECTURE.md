# aûXQént AI Office Architecture

**Product:** aûXQént AI Office  
**Descriptor:** The AI Office of aûXQént  
**Parent:** XûQ  
**Repository:** XuQ-Official-Organization/auXQent-AI-Office

## 1. Product boundary

aûXQént AI Office is not a separate O2San installation. It is an integrated, governed AI Office that belongs to the aûXQént Operations Workspace.

The office provides the human-facing organization, agent rooms, shared knowledge, task coordination, approvals, and operations visibility. The aûXQént backend remains the authority for identity, permissions, task execution, and policy enforcement.

## 2. Target deployment shape

The initial target is the Cloudflare account explicitly selected by the owner, using only products and quotas that are available without a paid subscription.

Candidate building blocks, subject to account eligibility and current free-tier limits:

- Cloudflare Workers + Static Assets: application shell and API.
- Cloudflare D1: relational records, migrations, audit metadata, and task state.
- Cloudflare Queues: asynchronous task dispatch only while within the free operation allowance.
- Cloudflare Workers AI: optional inference only for models that are available without paid billing, with a strict daily usage ceiling.
- GitHub: source control, review, and CI within the free allowance.

No R2 dependency is assumed. Large binary uploads are out of scope until a verified no-card, no-cost storage option is available. The core Shared Brain should initially store text and metadata in D1, with size limits and export support.

No resource is created or deployed by this architecture document.

## 3. Logical architecture

```text
Owner / Authorized Member
        |
        v
Responsive aûXQént AI Office UI
        |
        v
Authenticated API / Session Boundary
        |
        +--> Organization & RBAC
        +--> Agent Directory & Registry
        +--> Central Agent / Delegation
        +--> Policy & Approval Engine
        +--> Task Engine / Orchestrator
        +--> Shared Brain / Knowledge
        +--> Messenger / Activity
        +--> Automation Scheduler
        +--> Provider & MCP Registry
        +--> Analytics / Monitoring / Audit
        |
        v
D1 transactional state
        |
        +--> Queue dispatch (quota guarded)
        |
        v
Isolated task handlers
        |
        +--> Approved internal tools
        +--> Free-tier AI inference (optional)
        +--> External integrations (disabled until approved)
```

The policy engine must sit between agent intent and every consequential tool action. Model output is untrusted input, never an authorization decision.

## 4. Core domain model

The initial relational model should cover:

- organizations, memberships, roles, permissions
- departments, projects, agents, agent skills, agent-tool grants
- conversations, messages, rooms, presence, activity events
- knowledge documents, chunks, tags, sources, decisions, lessons
- tasks, task steps, dependencies, assignments, attempts, leases, results
- approval requests, approval decisions, policy rules, policy evaluations
- automation definitions, schedules, runs
- AI providers, model capabilities, quota snapshots, inference records
- MCP servers, tools, allow-lists, execution grants (disabled by default)
- audit events, health checks, metrics snapshots, system settings

All tenant-owned rows must carry an organization identifier. Queries must scope by the authenticated organization and membership, not by client-supplied IDs alone.

## 5. Task lifecycle

Supported lifecycle:

`DRAFT -> PENDING_APPROVAL -> QUEUED -> LEASED -> RUNNING -> SUCCEEDED`

Additional terminal or waiting states:

`WAITING_INPUT`, `WAITING_APPROVAL`, `RETRY_WAIT`, `FAILED`, `CANCELLED`, `EXPIRED`.

Requirements:
- Idempotency keys prevent duplicate task creation and execution.
- A lease has an owner, expiry, and heartbeat.
- Expired leases are recoverable.
- Retry policy is bounded and uses backoff.
- Cancellation is checked before every side-effect boundary.
- Dependencies must be satisfied before dispatch.
- Every state transition is recorded with actor, reason, and timestamp.
- Queue delivery is treated as at-least-once; handlers must be idempotent.
- A queue outage or quota exhaustion must leave tasks recoverable in D1.

## 6. Agent operating model

Each agent has a stable identity, department, purpose, instruction set, allowed capabilities, model eligibility, quota budget, and audit trail.

Agents may:
- read only the records allowed by their grants;
- propose plans and task breakdowns;
- request tool execution through the policy engine;
- write approved task outputs and knowledge records.

Agents may not:
- alter their own permissions;
- approve their own high-impact actions;
- access secrets;
- directly call unapproved external services;
- invoke MCP tools unless an owner has explicitly enabled the exact tool and scope.

The Chief / Central Agent coordinates work but does not bypass the same policy checks as any other agent.

## 7. Shared Brain

The Shared Brain is a structured knowledge system, not an unrestricted shared folder. It should support:
- organization rules and policies;
- brand and business context;
- projects and project notes;
- decisions with rationale and owner;
- lessons learned;
- research with source and date;
- task outputs and reports;
- agent-specific working notes with explicit access rules.

Knowledge records need provenance, visibility, owner, timestamps, revision history, and deletion/export rules. Search must enforce the same organization and document-level permissions as direct reads.

## 8. Security boundaries

- Authentication is distinct from authorization.
- Default deny for unknown routes, roles, tools, and provider models.
- Server-side role and resource checks on every mutation.
- CSRF protection for cookie-authenticated state changes.
- Secure, HttpOnly, SameSite cookies where cookie sessions are used.
- Rate limits and abuse controls on login, AI, and mutation endpoints.
- Content Security Policy and secure response headers.
- Input validation, output encoding, and safe Markdown rendering.
- No secrets in browser storage, logs, commits, or error messages.
- Approval records are immutable; corrections are appended as new events.
- Audit events are append-only from the application layer.

## 9. Free-tier operating policy

The system must be useful without inference. Core workflows such as organization, knowledge, task management, approvals, manual assignment, audit, and reporting must function without an AI call.

AI is an optional accelerator. Before each inference request:
1. verify the provider/model is explicitly configured as free eligible;
2. check the locally tracked budget and current provider quota where available;
3. apply a conservative per-request token/output ceiling;
4. stop requests when quota is uncertain or exhausted;
5. never fall back to a paid provider;
6. record usage and estimated quota consumption without storing private prompts unnecessarily.

Queue usage must be bounded. If the free quota is exhausted, task dispatch pauses and remains recoverable from D1.

## 10. Delivery phases

1. Repository baseline, requirements, and threat model.
2. Data model, migrations, authentication, and organization RBAC.
3. Core office UI and agent directory.
4. Shared Brain, decisions, lessons, and search.
5. Task engine, orchestration, leases, retries, cancellation, and approvals.
6. Messenger, activity, and agent rooms.
7. Free-tier AI adapter and quota enforcement.
8. Automation, monitoring, analytics, and administration.
9. MCP registry and policy controls (execution remains disabled by default).
10. Full integration, accessibility, security, load/quota tests, and deployment readiness.
11. Owner approval before any production deployment or production data/configuration change.

## 11. Explicit non-goals for the free baseline

- No promise of unlimited AI inference.
- No paid model fallback.
- No external MCP execution by default.
- No dependency on a paid Claude subscription, paid Vercel, paid database, paid email, or R2.
- No hidden upgrade path or automatic billing enablement.
