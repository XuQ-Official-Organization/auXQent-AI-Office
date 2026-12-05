# Cross-Application Integration Map

**Status:** Architecture contract — implementation pending  
**Applications:** XûQ Central Command Center and aûXQént AI Office  
**Last reviewed:** 2026-12-05

## 1. Purpose

This document defines safe integration boundaries between the two existing applications. It does not consolidate them, move features, select one application as the exclusive owner of overlapping capabilities, or authorize runtime execution.

Both applications remain first-class products:

- **XûQ Central Command Center** keeps its current portfolio/navigation experience and every existing AI Operations module, route, service, migration, and UI.
- **aûXQént AI Office** keeps its own Organization, Projects, AI Workforce, Central Agent, Orchestrator, Task Engine, AI Offices, Messenger, Knowledge, Automation, AI Providers, MCP, Analytics, Monitoring, Administration, and Security implementation.
- The applications retain separate repositories, Workers, databases, authentication boundaries, and release lifecycles.

## 2. Non-negotiable boundaries

1. No feature, route, service, table, or migration is deleted or hidden merely because the other application has an equivalent.
2. No direct cross-application database access or writes.
3. No implicit synchronization of mutable records.
4. No duplicate active execution for the same task, agent assignment, automation run, or MCP action.
5. A link or read-only status panel is not evidence that a cross-app API or runtime integration exists.
6. No credentials, session tokens, or provider secrets are passed through URLs, browser storage, or cross-app navigation.
7. Every future cross-app API requires explicit service authentication, tenant/organization mapping, least privilege, audit correlation, replay protection, and documented failure behavior.
8. High-impact actions continue to require the owning application's existing authorization and approval gates. A Command Center approval must not silently authorize an AI Office action, or vice versa.

## 3. Domain-by-domain status

| Domain | Command Center | AI Office | Current record authority | Integration status |
|---|---|---|---|---|
| Organization | Existing workspace/portfolio hierarchy and owner boundary | Existing organization and membership model | Separate database records; semantics are not yet mapped | No synchronization |
| Projects | Ecosystem portfolio references and navigation | AI Office's internal project/workspace records | Each application owns its own records | Link/reference only is the safe interim |
| GitHub | Provider connection and read-only resource inventory foundation | Repository integration/workspace capabilities retained in AI Office | Provider remains source of truth for GitHub objects; each app owns its local connection metadata | No cross-app connection sharing |
| AI Workforce | Existing module and data model retained | Existing agent directory/configuration and assignment workflows retained | Separate application records and execution boundaries | No shared agents or dispatch |
| Central Agent | Existing module retained | Existing planning/intake workspace retained | Separate plans/intakes and approval records | No cross-app plan/task handoff |
| Orchestrator | Existing module retained | Existing orchestration planning retained | Separate orchestration state | No shared execution |
| Task Engine | Existing task register and lifecycle retained | Existing task consumer foundation retained; execution feature-gated | Separate task records; no cross-app task identity contract | No task mirroring or dispatch |
| AI Offices | Existing directory/module retained | Existing department/room workspace retained | Separate office records | Navigation only until responsibilities are agreed |
| Messenger | Existing module retained | Existing conversation and notification workspace retained | Separate messages and participants | No message federation |
| Knowledge | Existing module retained | Existing document/brain library retained | Separate documents, permissions, and revisions | No shared search/index or ingestion |
| Automation | Existing module retained | Existing definitions and pending-run scheduler foundation retained | Separate automation definitions and run histories | No shared scheduler or action execution |
| AI Providers | Existing provider control-plane foundation retained | Existing provider/model registry and encrypted credential preparation retained | Each app owns its provider metadata and credentials; no credential sharing | No provider invocation or cross-app routing |
| MCP | Existing registry and controls retained | Existing MCP registry and controls retained | Separate tool grants and policy records | External execution remains disabled |
| Analytics | Existing module retained | Existing analytics foundation retained | Separate metrics and snapshots | No combined reporting yet |
| Monitoring | Existing diagnostics/incidents retained | Existing monitoring foundations retained | Separate incidents and health histories | No cross-app alert routing |
| Administration | Existing owner/admin module retained | Existing administration controls retained | Each app owns its account settings | No remote administration |
| Security | Existing security and approval controls retained | Existing security and vault controls retained | Each app enforces its own boundary | No shared identity/session assumption |

**Interpretation:** “Separate record authority” is an interim safety rule, not a final decision that the same business concept must permanently exist twice. A future owner-approved domain decision may define a canonical record and a read-only reference in the peer application. That decision must include a migration/compatibility plan and preserve existing data and behavior.

## 4. Interim user experience

Until a secure API contract exists:

- The Command Center may contain a clearly labeled project/resource link to the AI Office.
- AI Office may link back to the Command Center.
- Links must open the canonical application URL and rely on that application's own authentication.
- Do not pass access tokens, credential values, organization secrets, or sensitive task payloads in link parameters.
- Do not display invented live status. If there is no authenticated status API, show a navigation link only.
- Keep overlapping modules accessible in both applications. Do not remove a module from navigation as a shortcut to resolving architecture.

## 5. Future integration contract — required before implementation

Any proposed cross-app API must define and test:

- Stable application and tenant identifiers, with explicit owner-approved mapping.
- Service-to-service authentication and key rotation; no browser-held shared secret.
- Read scopes and write scopes separately.
- Resource identifiers and version/revision semantics.
- Idempotency keys and duplicate-request handling.
- Audit correlation IDs and redacted event payloads.
- Timeout, retry, rate-limit, partial-failure, and reconciliation behavior.
- Data minimization, retention, export, deletion, and backup implications.
- A single execution authority for each action, enforced server-side.
- Contract tests, negative authorization tests, tenant-isolation tests, and end-to-end verification.
- Rollback and compatibility behavior for both applications.

## 6. Decisions still required

These are deliberately unresolved and must not be inferred by implementation:

1. For each overlapping domain, whether the long-term model is independent, linked, read-only replicated, or API-federated.
2. Whether the Command Center should eventually provide a consolidated read-only operational overview of AI Office.
3. Which application is authoritative for each shared identity, organization, project, and resource identifier.
4. Which application is authorized to initiate each future cross-app action.
5. Whether any module should ever be deprecated or consolidated. No such deprecation is approved now.

## 7. Acceptance gates

- [x] Both applications and their existing modules are explicitly preserved.
- [x] Separate repositories, databases, authentication boundaries, and release lifecycles are documented.
- [x] Interim navigation-only integration is defined.
- [x] Direct database sharing, implicit mutable synchronization, shared credentials, and duplicate execution are prohibited.
- [ ] Owner-approved domain ownership decisions are recorded for every overlap.
- [ ] A versioned service-to-service API and tenant-mapping contract is implemented.
- [ ] Contract, tenant-isolation, authorization, idempotency, audit, and end-to-end tests pass.
- [ ] Cross-app navigation and any approved read-only status panels are verified on Android.
- [ ] Security review and owner approval are complete before enabling any cross-app write or execution.

**Release note:** This document is an architecture contract only. It does not connect the applications, change either database, grant access, enable provider execution, or authorize production deployment.
