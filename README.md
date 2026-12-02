# XûQ Nexus

**The AI Office of aûXQént**

XûQ Nexus is the integrated AI Office layer for the aûXQént AI Operations Workspace. It is designed as a complete multi-agent operating environment: Chief of Staff, specialist AI workforce, agent rooms, shared knowledge, task coordination, approvals, integrations, monitoring, and administration.

## Non-negotiable project requirements

- Complete implementation; not an MVP or frontend-only deliverable.
- $0 recurring-cost target: no paid AI, subscriptions, paid hosting, or automatic billing upgrades.
- Free-tier quotas must be enforced; work pauses safely when a quota is exhausted.
- Reuse the parent aûXQént workspace's identity, task engine, permissions, and monitoring.
- No production deployments, production data/settings/secrets changes, staging writes, paid services, or external MCP execution without explicit approval.
- No PR merges without explicit approval.

## Current status

This repository is a fresh starting point. The current branch adds the architecture, security policy, and full delivery checklist. Application implementation and integration are not yet complete. The parent aûXQént repository must be located and audited before integration can be implemented safely.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Implementation checklist](docs/IMPLEMENTATION_CHECKLIST.md)
- [Security policy](SECURITY.md)

## Delivery standard

A module is complete only after its frontend, backend, persistence, authorization, integrations, tests, observability, and release verification have all been checked. See the implementation checklist for the complete scope.
