# XûQ Nexus — Engineering Rules

XûQ Nexus is the integrated AI Office for aûXQént, under XûQ.

## Product objective
Build a complete, owner-governed AI operations office. Do not reduce the intended product to a demo, MVP, static mockup, or frontend-only implementation.

## Required product areas
1. Organization and departments
2. Agent directory, roles, skills, and permissions
3. Chief / Central Agent and controlled delegation
4. Orchestration, task planning, dependencies, queues, retries, leases, cancellation, and recovery
5. Agent offices, rooms, presence, and activity
6. Shared Brain: knowledge, decisions, lessons, project notes, and searchable records
7. Messenger and task-linked communication
8. Approvals and policy decisions
9. Automation and scheduled jobs
10. AI provider/model registry with free-tier eligibility and quota controls
11. MCP registry with disabled-by-default external execution
12. Analytics, monitoring, audit logs, and operational health
13. Administration, organization settings, membership, and security

## Non-negotiable operating constraints
- Target a $0 recurring-cost deployment. Do not enable paid plans, paid AI, paid APIs, or paid add-ons.
- Treat free-tier limits as hard ceilings. Fail closed when a quota is exhausted; never auto-upgrade or silently switch to a paid provider.
- Never commit credentials, API keys, tokens, cookies, or private user data.
- Do not implement secret display or secret retrieval in the client.
- External MCP execution, outbound messaging, destructive actions, production changes, and privileged GitHub/Cloudflare actions require explicit owner approval.
- MCP tools are disabled by default and must be allow-listed, scoped, and audited before any future activation.
- No agent may grant itself permissions, approve its own high-impact action, or bypass the policy engine.
- Keep production and development data separate. Never point test code at production data.
- Do not deploy, merge, modify production settings, production databases, or secrets without explicit approval.
- Prefer Android-friendly, browser-based workflows; do not require the owner to use a local terminal.

## Engineering requirements
- TypeScript strict mode.
- Validate all untrusted input at API boundaries.
- Enforce authorization server-side on every protected operation.
- Use parameterized SQL only.
- Add migrations for schema changes.
- Add tests for authorization, policy decisions, task lifecycle, quota handling, and critical API behavior.
- Log actor, action, target, timestamp, policy outcome, and correlation ID for auditable operations; never log secrets.
- Use accessible responsive UI, including keyboard navigation and clear loading/error/empty states.
- Document assumptions and any feature that is blocked by free-tier limits.

## Completion standard
A module is complete only when its UI, API, database schema/migrations, authorization, integrations, tests, documentation, and operational verification are complete. A checklist item must not be marked complete based on code presence alone.
