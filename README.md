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
- Responsive office UI shell connected to the API read routes.
- Initial unit tests for policy and task-state rules.

**Important:** This is a foundation branch, not a completed or production-ready system. The backend write workflows, task execution, real identity configuration, D1 provisioning, queue processing, AI integration, full module functionality, and end-to-end verification remain incomplete.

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

These checks are defined but have not yet been executed in this environment. Do not treat the foundation as verified until they and the integration/security tests pass.

## Release safety

No Cloudflare resources have been created for this project in the selected `auxqent@gmail.com` account at the time of the initial audit. No production deployment, database mutation, secret change, paid service, or external MCP execution is authorized by this repository.
