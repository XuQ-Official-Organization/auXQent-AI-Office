# XûQ Nexus

**The AI Office of aûXQént** · A product of **XûQ**

XûQ Nexus is the integrated, owner-governed AI Office for the aûXQént Operations Workspace. It brings the organization, AI workforce, Central Agent, task engine, office rooms, Shared Brain, messenger, approvals, automation, provider controls, MCP governance, analytics, monitoring, administration, and security into one coherent system.

## Product principles

- Complete product scope: not a demo, MVP, or frontend-only deliverable.
- Owner-governed execution: AI can propose and coordinate; the backend policy engine decides what is permitted.
- Zero recurring cost target: free plans and free-eligible AI only. No automatic upgrades or paid-provider fallbacks.
- Secure by default: deny-by-default permissions, tenant-scoped data, audited approvals, and MCP disabled by default.
- Android-friendly: browser-first operation; no owner-side terminal requirement.

## Current foundation

This repository currently contains:
- Product architecture and complete implementation checklist.
- Zero-cost operating policy.
- Initial multi-tenant D1 schema migration.
- Cloudflare Access JWT verification and organization membership lookup.
- Tenant-scoped read API foundation.
- Deny-by-default policy engine and task lifecycle rules.
- Responsive office UI shell connected to API routes.
- Backend workflows for organization profile, projects, draft tasks and cancellation, approval records, Shared Brain documents/revisions/search, internal Messenger, and paused automation definitions.
- Owner-only bootstrap for the initial departments, agents, rooms, and capabilities.
- 20 unit tests plus CI checks for TypeScript, JavaScript syntax, and SQLite migration schema.

**Important:** This remains an incomplete, non-production-ready draft. The latest implementation commit `55780c4d` adds decision and lesson list/create APIs. CI passed TypeScript, JavaScript syntax, SQLite migration schema smoke validation, and all 20 unit tests on that commit. The later checklist documentation commit `a077686d` has not yet received a separate CI run. Queue execution, full orchestrator/agent runtime, provider quota enforcement, complete module workflows, API/tenant-isolation integration tests, live D1/queue verification, accessibility, and security review remain incomplete.

## Architecture

See:
- [Architecture](docs/ARCHITECTURE.md)
- [Implementation checklist](docs/IMPLEMENTATION-CHECKLIST.md)
- [Zero-cost policy](docs/FREE-TIER-POLICY.md)
- [Engineering rules](AGENTS.md)

## Runtime

Target platform: Cloudflare Workers + Static Assets + D1, with Queues and Workers AI used only when needed and only within free quotas.

`wrangler.example.jsonc` is a template. It intentionally contains placeholders and must not be deployed as-is. A real D1 database ID, Cloudflare Access team domain/audience, and approved Worker origin are required before runtime setup.

## Development checks

- `npm run typecheck`
- `npm test`
- CI also checks JavaScript syntax and migration schema compatibility with SQLite.

The available checks passed on code commit `25726ecf` (20 unit tests). This does not verify live Cloudflare integration, end-to-end behavior, tenant isolation, accessibility, or production readiness.

## Release safety

No Cloudflare resources had been created for this project in the selected Cloudflare account at the time of the initial audit. No production deployment, database mutation, secret change, paid service, or external MCP execution is authorized by this repository.
