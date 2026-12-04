# aûXQént AI Office

**The AI Office of aûXQént** · A product of **XûQ**

aûXQént AI Office is the integrated, owner-governed AI Operations Workspace. Its full product scope covers Organization, Projects, GitHub, AI Workforce, Central Agent, Orchestrator, Task Engine, AI Offices, Messenger, Knowledge, Automation, AI Providers, MCP, Analytics, Monitoring, Administration, and Security.

## Product and operating principles

- Complete product scope: not an MVP or frontend-only deliverable.
- Owner-governed execution: model output is untrusted; server-side policy and approval checks govern consequential actions.
- Zero recurring cost target: free plans and verified free-eligible AI only. No automatic upgrades or paid-provider fallback.
- Secure by default: deny-by-default authorization, tenant-scoped data, audited mutations, and MCP execution disabled by default.
- Android-friendly: browser-first owner workflows; no owner-side CLI requirement.
- No production changes without explicit owner approval.

## Repository status

**Status: IN PROGRESS — NOT PRODUCTION READY.**

The active provider-preparation branch is `feat/provider-ready-disabled`; the work is tracked in [draft PR #3](https://github.com/XuQ-Official-Organization/auXQent-AI-Office/pull/3). The older foundation PR is not the active provider-preparation branch.

The repository includes:
- Multi-tenant D1 schema and migration validation.
- Cloudflare Access JWT verification, active organization membership resolution, role policy checks, and tenant-scoped API operations.
- Organization bootstrap, organization profile, member/invitation administration, project and project-membership workflows, milestones, tasks, dependencies, artifacts, task events, and attempt history.
- Approval records and audit events.
- Shared Brain documents, revisions, research, decisions, and lessons with visibility controls.
- Internal Messenger, conversation participants, notifications, unread state, and read tracking.
- Agent directory/configuration surfaces, instruction revisions, and capability metadata.
- Central Agent plan workspace with strict validation, tenant-scoped draft persistence, revision-guarded editing/cancellation, owner approval, and atomic conversion of approved plans into queued tasks.
- A bounded, typed task consumer for `artifact.create_text`; it remains disabled by default. Arbitrary code, shell, network, provider, and MCP execution are not supported.
- Automation definitions, run-history APIs, and a deduplicated 15-minute schedule tick that creates pending runs behind a default-off feature gate; automation action execution remains disabled.
- Analytics, monitoring, incident records, audit explorer, data-export requests, and AI Office department/room directory.
- Security controls including CSRF Origin validation, security headers, and a D1-backed mutation rate limiter.
- AI provider registry, model metadata, encrypted credential storage/revocation preparation, and adapter contracts. Provider credentials are not configured, providers/models remain disabled, and no provider calls are made.
- CI checks for TypeScript, browser JavaScript syntax, UI selector integrity, SQLite migration schema, and unit/API-boundary tests.

The implementation checklist is the authoritative source for per-module completion and remaining verification: [docs/IMPLEMENTATION-CHECKLIST.md](docs/IMPLEMENTATION-CHECKLIST.md).

## Runtime architecture

Target platform: Cloudflare Workers + Static Assets + D1. Cloudflare Queues and Workers AI may be added only after free-plan eligibility and quota safeguards are verified. The core workspace must remain usable without AI inference.

`wrangler.example.jsonc` is a template only. It contains placeholders and **must not be deployed as-is**. A real database ID, Access team domain/audience, approved application origin, and environment-specific configuration are required. The template includes an explicit `previews` block for Wrangler Preview compatibility.

No R2 dependency is assumed. No-card and zero-cost constraints are documented in [docs/FREE-TIER-POLICY.md](docs/FREE-TIER-POLICY.md).

## Known release blockers

The following capabilities are not yet complete or operationally verified:
- Deployment of the typed Task Engine consumer and live D1 migration/runtime verification; dedicated dead-letter storage and replay remain.
- AI-generated Central Agent planning, delegation runtime, and authenticated agent execution. Structured validation, draft UI, owner approval, and queued task creation are implemented.
- Vendor-specific provider setup, model discovery, live health checks, runtime inference, verified free-tier eligibility, usage accounting, budget enforcement, and emergency provider kill switch. The provider feature is prepared but deliberately disabled pending owner selection.
- Automation action interpreter, isolated execution worker, and scheduler activation. The scheduler currently creates pending run records only and is disabled by default.
- MCP execution runtime, endpoint protections, and per-tool grant enforcement. MCP remains disabled.
- Export generation/retention operations and automated alert delivery.
- Comprehensive browser/E2E, cross-tenant isolation, accessibility, and real mobile-device testing.
- Live D1 migration/application verification, isolated staging validation, and independent security review.
- Reproducible dependency installation with a committed lockfile.
- Final environment configuration, release-candidate checks, production deployment, and post-deployment verification.

These are release blockers, not completed features. See the checklist and [security threat model](docs/SECURITY-THREAT-MODEL.md).

## Development checks

- `npm run typecheck`
- `npm test`
- `node --check public/app.js`
- `node .github/scripts/check-ui-integrity.mjs`
- `python3 .github/scripts/validate-migration.py`

The GitHub Actions workflow runs these checks on branch updates. Passing CI verifies the tested repository checks only; it does not prove live Cloudflare integration, end-to-end behavior, security approval, or production readiness.

## Release safety

- Do not deploy the example configuration.
- Do not apply migrations to live D1 until the target environment and write are explicitly approved.
- Do not add or change production secrets/settings without explicit approval.
- Do not enable paid AI, paid plans, or automatic paid fallbacks.
- Do not activate external MCP execution without explicit approval and a completed security review.
- Do not merge PR #3 or claim production release until all checklist gates have evidence and the owner authorizes the release action.
