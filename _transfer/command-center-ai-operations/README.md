# Isolated AI Operations transfer workspace

This branch preserves AI Operations source work from XûQ Central Command Center PR #17 for selective reconciliation into aûXQént AI Office.

- Source repository: https://github.com/XuQ-Official-Organization/XuQ-Central-Command-Center
- Source branch: `feat/unified-management-architecture`
- Source commit at transfer: `fdafd06a7a2d4b11d4be0083be4ac96288cd65e4`
- Destination branch: `transfer/command-center-ai-operations`
- Imported files: 56 source files, stored under `source/` without overwriting active AI Office files.

## Preserved domains

Task Engine and task lifecycle; AI Workforce; Knowledge; Orchestration and Central Agent; AI Offices; Messenger; Automation planning; AI Provider control plane; MCP registry; Analytics; Monitoring; Administration; approval and action-policy foundations.

## Transfer rules

1. This is an isolated source snapshot, not a live integration or production-ready port.
2. Compare every module against existing AI Office code before adoption; do not overwrite existing implementations.
3. Reconcile migration dependencies and renumber/adapt migrations to the AI Office sequence. Do not apply imported migrations directly.
4. Port only missing capabilities into native AI Office paths and update tests.
5. Keep paid AI, autonomous task/automation execution, provider mutations, and external MCP execution disabled until separately approved.
6. Do not deploy or merge this branch without separate approval.

The source Command Center branch remains unchanged during this preservation step. No production data, secrets, settings, or deployments were modified.
