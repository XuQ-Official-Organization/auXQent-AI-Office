# Preserved Command Center AI Operations work

This branch is reserved for transferring AI Operations implementation work out of the XûQ Central Command Center repository.

Source: https://github.com/XuQ-Official-Organization/XuQ-Central-Command-Center/tree/feat/unified-management-architecture
Source commit: f4f03a569e0f1620b3833e5e00975f9517103361

The source branch contains migrations 0008–0023, AI Operations service modules, API routes, UI work, and tests. The destination AI Office already has overlapping Task Engine, orchestration, automation, policy, and execution implementations. These must be reconciled selectively—not blindly copied over active files or migrations.

No production data, secrets, runtime configuration, or deployment has been changed. This branch is an isolated transfer workspace. Each imported component must be adapted to the AI Office schema, architecture, and migration sequence and verified before integration.

## Transfer scope

- Task Engine and task-run lifecycle
- AI Workforce / agent registry
- Knowledge library
- Orchestration and Central Agent
- AI Offices and Messenger
- Automation planning
- AI Provider control plane
- MCP registry
- Analytics and Monitoring
- Administration and approval/security controls

## Required next steps

1. Compare each source service and migration against the existing AI Office implementation.
2. Identify genuinely missing capabilities and avoid duplicate services/tables/routes.
3. Port only missing functionality into native AI Office paths.
4. Renumber and reconcile migrations against the existing db/migrations sequence.
5. Integrate relevant tests and run the complete AI Office CI suite.
6. Keep execution, paid AI, external MCP, and production changes disabled until separately approved.