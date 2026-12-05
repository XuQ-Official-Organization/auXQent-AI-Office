# Isolated AI Operations transfer workspace

Preserved AI Operations source work from XûQ Central Command Center PR #17 for selective reconciliation into aûXQént AI Office.

- Source repository: https://github.com/XuQ-Official-Organization/XuQ-Central-Command-Center
- Source branch: `feat/unified-management-architecture`
- Source commit: `fdafd06a7a2d4b11d4be0083be4ac96288cd65e4`
- Destination branch: `transfer/command-center-ai-operations`
- Preserved source paths: 72 unique files under `source/`, including AI Operations migrations, services, tests, API route source, frontend assets, credential-vault/approval foundations, and architecture/security documentation.

## Preserved domains

Task Engine; AI Workforce; Knowledge; Orchestration and Central Agent; AI Offices; Messenger; Automation planning; AI Provider control plane; MCP registry; Analytics; Monitoring; Administration; action approvals/policy; encrypted credential-vault foundation; related UI/API source.

## Central Command Center ownership candidates (not transferred as AI Office ownership)

Organization-wide provider connection management/adapters (GitHub App, Cloudflare, Supabase, Vercel), provider resource inventory, ecosystem project/shortcut management, shared rate-limiting/request-guard infrastructure, and GitHub installation state. Reconcile these through explicit cross-app contracts rather than duplicate ownership.

## Transfer rules

1. This is a preserved source snapshot, not a production-ready port or live integration.
2. Compare every module against existing AI Office code before adoption; do not overwrite active implementations.
3. Reconcile migration dependencies and renumber/adapt migrations to the AI Office sequence. Never apply imported migrations directly.
4. Port only missing capabilities into native AI Office paths and update tests.
5. Keep paid AI, autonomous task/automation execution, provider mutations, and external MCP execution disabled until separately approved.
6. Do not merge or deploy this branch without separate approval.

The source Command Center branch remains unchanged. No production data, secrets, settings, or deployments were modified.
