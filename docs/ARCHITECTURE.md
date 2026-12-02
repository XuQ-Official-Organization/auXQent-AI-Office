# XûQ Nexus Architecture

**Product:** XûQ Nexus — The AI Office of aûXQént  
**Purpose:** A complete, integrated AI-office layer for the aûXQént AI Operations Workspace.  
**Cost rule:** $0 recurring-cost target. No paid APIs, subscriptions, paid AI inference, paid hosting, or automatic upgrades.

## Product boundary

XûQ Nexus is not a separate standalone business product. It is the AI Office capability of aûXQént. It must integrate with the parent workspace's identity, organizations, projects, permissions, task engine, audit trail, and monitoring rather than duplicate them.

The repository supplied for this work is currently a documentation-only starting point. The existing aûXQént application repository and its production Cloudflare resources must be located and inspected before integration or deployment.

## Core capabilities

1. **Office Home:** current work, agent status, approvals, alerts, and activity.
2. **Chief of Staff:** central coordinator that routes work to authorized specialist agents.
3. **AI Workforce:** specialist profiles, role boundaries, capabilities, availability, and status.
4. **Agent Rooms:** scoped workspaces with task context and activity history.
5. **Shared Brain:** versioned knowledge, rules, decisions, project context, research, lessons, and daily logs.
6. **Office Board:** task ownership, priority, lifecycle, dependencies, leases, retries, and recovery.
7. **Approvals:** explicit human approval for consequential actions and all external side effects.
8. **Integrations:** GitHub and Cloudflare first; additional MCP integrations remain disabled until explicitly approved.
9. **Observability:** audit events, model usage, quotas, latency, failures, and operational health.
10. **Administration and Security:** RBAC, sessions, secrets boundaries, policy controls, export, and retention.

## Proposed free-tier-first architecture

- **GitHub:** source control, review, CI within free quotas. Never merge or deploy without owner approval.
- **Cloudflare Workers + Static Assets:** application/API hosting, only after the account's current free-plan limits are checked.
- **Cloudflare D1:** relational application data, only after schema and quota validation.
- **Workers AI:** optional inference using only models explicitly available within the free allocation. Enforce a hard daily budget and fail closed at quota exhaustion.
- **Durable Objects / Queues / Workflows:** use only where required by the task lifecycle and only after current free-tier eligibility and limits are verified.
- **Browser storage:** local UI preferences only; never use as the authoritative store for business data.
- **No R2 dependency:** the initial design must not require a payment card or paid object storage. Large file storage remains out of scope until a genuinely free, approved solution is verified.

## Non-negotiable execution controls

- Read-only discovery first.
- No production Worker changes, deployments, database migrations, settings changes, or secret changes without explicit approval.
- No new preview/staging environment or staging writes without explicit approval.
- No paid AI, paid APIs, automatic billing upgrades, or paid Cloudflare products.
- No external MCP execution or outbound side effects without explicit approval.
- Agents operate with least privilege and task-scoped capabilities.
- All consequential actions require approval and an auditable record.
- Never store plaintext credentials in Git, D1, logs, prompts, or agent memory.

## Integration contract

Before implementation, inspect the parent aûXQént workspace and reuse its existing:
- authentication and organization membership;
- projects and task identifiers;
- task engine and orchestration lifecycle;
- role/permission model;
- audit and monitoring conventions;
- AI provider abstraction and quota controls.

Do not create a competing identity system, duplicate task engine, duplicate production database, or parallel production Worker. If the parent repository cannot be located or accessed, record the integration as blocked rather than guessing.

## Delivery gates

1. Repository and account discovery.
2. Architecture and data-model review.
3. Implementation on a non-default Git branch.
4. Automated tests and security checks.
5. Human review of the pull request.
6. Explicit approval for any staging write.
7. Explicit production approval before deployment.
8. Post-deployment verification and rollback readiness.

A feature is not complete merely because its UI exists. Completion requires frontend, backend, persistence, authorization, tests, integration, observability, and verified deployment where applicable.
