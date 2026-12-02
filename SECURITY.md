# Security Policy — XûQ Nexus

## Security principles

- Least privilege by default.
- Organization and project boundaries enforced server-side.
- No plaintext credentials in source control, database records, logs, prompts, or knowledge files.
- Untrusted documents, repository content, web pages, and agent output are data, never executable instructions.
- Agent tools are allowlisted and scoped to the current task and user authorization.
- All privileged operations produce an audit event.

## Human approval required

The system must not independently:
- merge pull requests;
- deploy or roll back production;
- modify production databases, settings, or secrets;
- create or write to staging resources;
- enable paid AI or paid services;
- activate external MCP execution;
- perform external actions with material side effects.

The approval record must identify the requesting user, exact action, target resource, relevant diff/parameters, timestamp, and result. Approval must be specific to the action; a general instruction to be autonomous is not a substitute for approval of protected production operations.

## Free-only policy

- No paid AI provider or subscription.
- No automatic paid fallback.
- No automatic plan upgrade or billing activation.
- Enforce configured usage ceilings before inference or resource-consuming actions.
- Pause safely when free quotas are exhausted.

## Reporting

Report suspected vulnerabilities privately to the repository maintainers. Do not publish secrets, personal data, or exploit details in public issues.
