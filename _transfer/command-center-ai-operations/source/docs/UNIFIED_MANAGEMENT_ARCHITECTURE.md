# Unified Management Platform Architecture

**Status:** Proposed target architecture  
**Product:** XûQ Central Command Center  
**Decision:** Evolve the current project-and-shortcut launchpad into a provider-independent management and operations platform.  
**Production impact:** None. This document is on a feature branch; it does not change production code, databases, settings, or secrets.

## 1. Product definition

XûQ Central Command Center is the ecosystem-level portfolio, navigation, and provider-inventory surface. It lets the owner organize project references, find service destinations, connect supported providers for read-only discovery, and see verified resource and connection status.

It is not a replacement for connected products or their internal operating workspaces:
- The Command Center owns the ecosystem directory, resource links, provider connection metadata, normalized read-only inventory, and its own access/security controls.
- Each connected product remains authoritative for its own users, projects, tasks, agents, workflows, data, and operational history.
- Provider consoles and first-party application workspaces are opened for functions that belong to those products.
- The interface distinguishes Command Center-owned records, synchronized read-only provider data, and external navigation.

## 2. Core architecture principles

1. **Provider-independent core.** Workspaces, resource identities, capabilities, activity, and tasks do not depend on GitHub-specific fields.
2. **Extensible provider adapters.** Each provider implements a shared adapter contract. Adding a provider must not require redesigning portfolio, navigation, or dashboards.
3. **Dynamic inventory.** Organizations, repositories, Workers, databases, projects, domains, and services are discovered or registered at runtime. No fixed list of resources is treated as permanent.
4. **Provider remains source of truth.** The Command Center stores connection metadata, normalized resource identity, status snapshots, and operational references. It does not silently become a second copy of provider data.
5. **Explicit ownership and execution authority.** Define the record owner and side-effect authority for each domain and each application. Preserve existing Command Center and AI Office modules while overlap is reconciled; do not force exclusive ownership or remove working functionality merely to eliminate duplication. Cross-app reads and writes must use documented APIs and scoped authorization.
6. **Capability-driven UI.** Show actions only when the adapter supports them and the connection has the required scopes.
7. **Secure by default.** Least-privilege scopes, owner isolation, encrypted credentials, audit trails, explicit action policies, and safe failure states.
8. **Expandable hierarchy.** New organizations, brands, projects, systems, environments, providers, and resources can be added, moved, paused, archived, or disconnected without code changes to the core portfolio.
9. **Mobile-first operations.** Important monitoring, triage, approvals, and safe management workflows must work on Android-sized screens.
10. **No hidden activation.** Paid AI, production mutations, external MCP execution, destructive operations, and other high-impact actions remain disabled until explicitly approved.

## 3. Domain model and source-of-truth boundaries

### 3.1 Organization and portfolio

Retain and evolve the existing owner-scoped workspace hierarchy:
- organization
- business / brand
- project / website / application
- system / platform
- environment
- optional nested groups

The existing `projects` records are the current portfolio foundation. Avoid renaming or deleting them in a way that breaks existing owner data. Introduce compatibility migrations and API adapters before any model transition.

### 3.2 Provider connections

A provider connection represents an authorized account or installation, not a resource:
- provider key (for example `github`, `cloudflare`, `supabase`, `vercel`)
- owner / organization scope
- display name
- authorization method
- granted scopes / permissions
- connection state (connected, needs reauthorization, degraded, disconnected)
- last successful check
- token reference (never a plaintext token)
- created / updated timestamps

Credentials must never be placed in browser storage, source control, logs, ordinary resource metadata, or plaintext D1 columns. The implementation must choose and document a supported encrypted-secret storage and rotation strategy before OAuth or API-token persistence is enabled.

### 3.3 Unified resource inventory

A resource is a normalized reference to an external or native entity:
- stable internal ID
- workspace / parent ID
- provider key
- connection ID (nullable for native resources)
- provider resource type
- external resource ID
- display name and description
- canonical provider URL (optional)
- environment and lifecycle
- normalized status
- capabilities supported by its adapter
- safe, non-secret metadata
- source-of-truth provider
- last discovered / synchronized timestamp

Use a unique constraint on owner + connection + provider resource type + external resource ID to prevent duplicate imports. Discovery must be idempotent. Disconnecting a provider must not silently delete portfolio records or provider-owned resources; offer explicit archive/remove behavior with clear consequences.

### 3.4 Resource links

Keep quick links as a lightweight convenience, but do not treat them as the resource model. A resource may have a canonical URL, while a shortcut is a user-pinned navigation target. Do not create duplicate website registries.

### 3.5 Domain ownership boundary

The Command Center owns only these native domains:
- **Portfolio directory:** ecosystem-level business, project, website, application, and system references. These are navigation and inventory records, not a duplicate of each product's internal project database.
- **Resource directory:** shortcuts, favorites, recent destinations, categories, environment labels, and hierarchy.
- **Provider integrations:** owner-authorized connections, granted-scope metadata, connection health, and read-only resource discovery.
- **Normalized inventory:** external resource identities, safe metadata, source provider, and synchronization freshness.
- **Operations Center:** diagnostics for the Command Center itself and concise provider/inventory health summaries.
- **Owner access and recovery:** the Command Center's own authentication boundary, preferences, backup/restore, and security controls.

The separate **aûXQént AI Operations Workspace** in `XuQ-Official-Organization/auXQent-AI-Office` is a peer application with its own implementation of Organization, Projects, AI Workforce, Central Agent, Orchestrator, Task Engine, AI Offices, Messenger, Knowledge, Automation, AI Providers, MCP, Analytics, Monitoring, Administration, and Security.

**Preservation rule:** existing Command Center modules, screens, routes, services, and migrations are retained. Do not remove or rewrite a working Command Center feature merely because AI Office contains an equivalent capability. The two applications may expose complementary or parallel workflows while the integration model is clarified.

**Reconciliation rule:** for every overlapping domain, document (1) each application's purpose and user-facing responsibility, (2) which database owns each record, (3) whether data is linked, imported read-only, or independently maintained, (4) which application is allowed to execute side effects, and (5) the navigation path between them. Do not silently synchronize mutable records, create duplicate execution pipelines, or let one application mutate the other's database. Cross-application operations require explicit APIs, scoped authentication, auditability, and approval policy.

The Command Center may register and link the AI Office as an ecosystem project. Both applications retain their existing feature work; future consolidation or deprecation requires a separate explicit owner decision.
## 4. Provider adapter contract

Each adapter must expose a consistent contract:
- provider metadata and supported resource types
- authorization start / callback or installation flow
- connection health check
- discover / list resources with pagination and incremental cursors
- normalize provider resources into the unified inventory
- fetch read-only status/details for supported resource types
- expose a machine-readable capability list
- execute only explicitly supported actions through a central policy gate
- translate provider errors into safe, user-readable error categories
- provide rate-limit and retry metadata

Provider-specific code belongs inside adapter packages. Core portfolio, navigation, permissions, task records, and dashboards must not contain provider-specific branching.

### Initial adapter order

1. **GitHub:** organization and repository discovery; private/public visibility; repository metadata; branches, issues and pull-request summaries where authorized.
2. **Cloudflare:** account and resource discovery for Workers, D1, R2, DNS and deployments, limited to granted scopes.
3. **Supabase:** project discovery and safe metadata for database, Auth, Storage and Edge Functions. Never expose service-role or secret keys to the browser.
4. **Vercel:** team/personal-account and project inventory are read-only through API-token authorization. OAuth refresh lifecycle, domains, and deployment inventory remain future implementation work.
5. Additional providers through the same adapter contract.

An adapter is not considered complete merely because its connection succeeds. It must pass discovery, pagination, deduplication, permissions, error handling, refresh, disconnect and test coverage.

## 5. Capability and action policy

Every action must declare:
- provider and resource type
- capability identifier
- required provider scopes
- risk level (read, low-impact write, high-impact write, destructive, billing/security)
- whether confirmation is required
- whether owner approval is required
- idempotency behavior
- audit fields
- rollback or recovery guidance, when possible

Default policy:
- Read-only discovery and status checks may run after the owner authorizes the connection.
- Low-impact writes require an explicit user action and confirmation.
- Production changes, destructive actions, billing changes, secrets, paid AI activation, and external MCP execution require explicit owner approval.
- No adapter may bypass the central action policy.
- UI must never display an action as available if the connection lacks its required scope.

## 6. Synchronization and activity

Use a durable synchronization model:
- per-connection sync state and cursor
- paginated discovery
- idempotent upserts
- backoff for rate limits and transient errors
- explicit partial-success status
- last successful sync and last error category
- manual refresh
- future scheduled refresh only after operational and cost review

Do not continuously poll providers from page rendering. Dashboards should use cached normalized snapshots and show their freshness.

Every consequential operation should create an append-only audit event containing actor, action, target, provider, timestamp, result, correlation ID, and redacted details. Never log access tokens, passwords, private keys, or secret payloads.

## 7. Navigation and user experience

The home screen should be an actual command dashboard:
- organization-wide health and status
- priority alerts and approvals
- tasks due / blocked / in progress
- project and business portfolio summary
- provider connection health
- recent operational activity
- quick actions that are capability- and permission-aware

Primary navigation should be organized around work, not vendor logos:
- Command
- Portfolio
- Operations
- Development
- Infrastructure
- Data
- AI Workforce
- Knowledge & Communication
- Intelligence
- Administration & Security

Provider pages should be reachable through Integrations and contextual resource views. A provider must not create a second copy of a domain module.

All major flows must support narrow mobile viewports, clear loading/empty/error states, keyboard accessibility, and readable status labels. Consider PWA installation as an optional presentation enhancement, not as a substitute for native functionality.

## 8. Migration strategy

The current production application is a useful foundation but is still a launchpad. The migration must be incremental and preserve existing data:
1. Inventory the existing schema, API routes, UI flows, backups, bindings and production state.
2. Define provider-neutral schema and compatibility layer.
3. Add provider connections and unified resource inventory with safe migrations.
4. Preserve current projects, parent-child hierarchy, shortcuts, favorites, notes and backup compatibility.
5. Implement integration connection lifecycle and read-only discovery first.
6. Replace shortcut-centric home screen with command dashboard and resource-aware portfolio.
7. Add provider-specific read-only management views.
8. Add action policy, audit events and guarded writes.
9. Implement task, agent, orchestration and automation domains with explicit ownership boundaries.
10. Complete testing, security review, owner browser verification and release checks.

No migration may drop or rewrite existing production data without a reviewed migration plan and explicit approval.

## 9. Acceptance criteria

The platform is not complete until:
- Providers can be connected, checked, refreshed, reauthorized and disconnected safely.
- Resources can be discovered dynamically and deduplicated.
- Adding a provider does not require changing core workspace or dashboard logic.
- Public and private repositories are represented according to granted permissions.
- Cloudflare, Supabase and Vercel resources are first-class inventory items, not merely links.
- Each resource view distinguishes live provider data, cached snapshots, and local metadata.
- Supported actions are capability- and scope-gated and generate audit events.
- No secrets are exposed to the browser, logs, backups or repository.
- Existing portfolio data and backup import/export remain compatible.
- Search, filters, hierarchy and mobile navigation work across all resource types.
- CI, typecheck, tests, dependency/security scans and production build pass.
- Owner-authenticated browser tests and post-deployment Worker log review pass.
- Production deployment and any production writes remain behind the owner's explicit approval.

## 10. Implementation checklist

### Discovery and design
- [x] Audit the current schema, API, UI, and compatibility constraints.
- [ ] Inventory every organization repository and its visibility; this requires an approved live GitHub App connection.
- [ ] Inventory current Cloudflare Worker, D1, bindings, and Access policy through an approved live connection.
- [ ] Inventory Supabase and Vercel accounts/projects through approved live connections.
- [x] Define normalized provider, connection, resource, sync, credential-reference, audit, and approval schemas.
- [x] Define the initial capability taxonomy and central action risk-policy contract.

### Core platform
- [x] Provider adapter interface and registry for GitHub, Cloudflare, Supabase, and Vercel.
- [x] Owner-scoped provider connection metadata and API lifecycle for Cloudflare, Supabase, and Vercel API tokens; GitHub App installation callback primitives are implemented.
- [x] AES-256-GCM encrypted credential vault with owner/connection binding and redacted audit summaries.
- [ ] Credential key rotation, re-encryption, and revocation lifecycle.
- [x] Unified resource inventory with idempotent provider discovery and owner-integrity triggers.
- [x] Provider pagination and resumable cursors for current read-only adapters.
- [ ] Scheduled synchronization, retry/backoff policy, stale-resource reconciliation, and freshness indicators.
- [x] Central action-policy engine, persistent approval requests, and append-only audit events.
- [ ] Wire policy evaluation and atomic approval consumption into all sensitive execution paths before enabling any mutation.
- [ ] Dynamic module/navigation registry and feature capability management.
- [ ] Unified command dashboard, cross-module activity feed, and resource detail views.
- [x] Existing backup compatibility and workspace hierarchy migration tests; provider/approval backup and restore coverage remains pending.

### Integrations
- [x] GitHub App read-only organization/repository discovery and installation-token lifecycle primitives.
- [x] Cloudflare API-token verification and read-only Workers/D1 discovery.
- [x] Supabase API-token verification and read-only organization/project discovery.
- [x] Vercel API-token verification and read-only team/personal-account/project discovery.
- [ ] Vercel OAuth authorization-code and refresh-token lifecycle; current integration requires a manually supplied access token.
- [ ] Vercel deployment and domain inventory; no deployment mutation is enabled.
- [ ] GitHub branches, issues, pull-request summaries, and workflow run inventory.
- [ ] Cloudflare R2, DNS, deployment and broader account resource inventory.
- [ ] Supabase database/Auth/Storage/Edge Function metadata inventory.
- [ ] Provider-side token revocation, permission-change detection, and reauthorization workflows.
- [ ] Live owner-session verification for every provider and real-account pagination/rate-limit testing.

### Operations and workforce
- [x] Task Engine foundation provides the sole owner-scoped task register, status/priority transitions, workspace association, dependencies, and append-only activity history.
- [x] Task dependency UI lists blockers and adds dependencies with cycle prevention.
- [x] Manual task-run tracking supports owner-scoped idempotent run records, safe status transitions, and append-only run history; it does not execute work.
- [ ] Agent/automation execution-run lifecycle, provider authorization, and policy-gated execution; no agent or automation execution is enabled.
- [x] AI Workforce profile registry and task assignment workflows consume the Task Engine APIs; agent profiles, status transitions, assignments, and activity are owner-scoped and auditable.
- [ ] Implement provider/model routing, execution runtime, budgets, evaluation, and monitoring; no model calls or agent execution are enabled.
- [x] Orchestrator planning composes existing Task Engine records, validates dependency order and external blockers, and tracks readiness/completion without duplicating tasks.
- [ ] Orchestrator agent dispatch, automation execution, and provider actions remain disabled until central policy and one-time approval consumption are enforced.
- [ ] Automation owns workflow definitions and execution schedules.
- [x] Monitoring provides owner-scoped health diagnostics for provider connections/syncs, failed task runs, overdue tasks, and failed audit actions.
- [x] Persistent incident evaluation, acknowledgement/resolution lifecycle, and append-only incident history are implemented.
- [ ] Scheduled health probes, alert routing, and notification channels remain incomplete.
- [ ] Persisted incidents, alert routing, notification channels, and scheduled health probes.
- [x] Analytics consumes owner-scoped Task Engine, AI Workforce, Knowledge, Orchestrator, and provider inventory read models without duplicating operational records.
- [ ] Historical trend snapshots, custom reports, exports, and scheduled analytics.
- [x] Knowledge document library foundation provides owner-scoped documents, immutable versions, HTTPS references, publication lifecycle, and append-only events.
- [ ] Knowledge semantic retrieval/ingestion and Messenger integration follow the same permission and audit model.
- [ ] AI Offices, Central Agent, AI Providers, MCP, Administration, and Security modules are implemented and integrated.

### Quality and release
- [x] Automated typecheck, unit/contract tests, browser syntax, whitespace validation, Worker dry-run build, dependency audit, and secret scanning pass on the current verified PR head.
- [ ] Migration, API integration, browser, accessibility, and end-to-end tests cover all operational modules and provider paths.
- [ ] Owner isolation and authorization tests cover every new domain and execution path.
- [ ] Android/mobile accessibility and owner-authenticated browser verification.
- [ ] Worker logs, observability, incident handling, and recovery procedures reviewed.
- [ ] Owner approval for production schema/data writes and deployment.
- [ ] Post-release verification and rollback plan.
 
## 11. Current known gap

The existing production release still contains the original workspace and shortcut experience. The unified provider and approval foundation exists only on draft PR #17 and has not been merged or deployed. The draft currently includes owner-scoped connection/resource/audit schemas, encrypted credential primitives, GitHub App installation primitives, read-only adapters for GitHub, Cloudflare, Supabase, and Vercel API tokens, Integrations UI, an Approval Center, central action-policy primitives, a global same-origin JSON/body-size boundary, and a native Task Engine foundation with owner-scoped task records, dependencies, status transitions, and audit history.

The provider integrations are not yet live: no provider credential or encryption secret is configured, no real account has been connected, and migrations 0004–0014 have not been applied to production. Vercel OAuth is not implemented. Provider writes and operational execution are intentionally unavailable until approval consumption and policy enforcement are wired end to end.

The Task Engine core and AI Workforce registry/assignment foundation are implemented in the draft. Agent execution, provider/model routing, budgets, and evaluation remain disabled. Central Agent, AI Offices, Messenger, Automation, AI Providers, MCP, Analytics custom reporting, exports and scheduled snapshots, Monitoring scheduled probes/alerts, Administration, and full Security operations remain incomplete. Orchestrator planning is implemented; agent dispatch and automation execution remain incomplete. Knowledge semantic retrieval/ingestion remains incomplete. The current draft is a verified architecture/integration foundation, not the completed XûQ Central Command Center.
