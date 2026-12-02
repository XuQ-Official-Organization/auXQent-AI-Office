# Zero-Cost Operating Policy

## Goal

Keep recurring infrastructure and AI costs at **$0**. Free-tier use is allowed only while the account remains on free plans and the relevant service quota is not exceeded.

## Current verified Cloudflare reference limits

The following are documented free-plan limits, not a guarantee of unlimited capacity:

| Service | Free allowance / limit | Product behavior when exceeded |
|---|---:|---|
| Workers | 100,000 requests/day; 10 ms CPU per request | Requests may fail or be limited |
| Workers AI | 10,000 Neurons/day | Further inference fails unless the account upgrades |
| Queues | 10,000 operations/day; 24-hour retention | Queue operations are limited; messages have short retention |
| D1 | 5 million rows read/day; 100,000 rows written/day; 5 GB total account storage; 500 MB per database; 10 databases/account | Queries fail after daily row limits; writes/schema changes stop at storage limits |

Sources:
- Cloudflare Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- Workers AI pricing: https://developers.cloudflare.com/workers-ai/platform/pricing/
- Queues pricing: https://developers.cloudflare.com/queues/platform/pricing/
- D1 pricing: https://developers.cloudflare.com/d1/platform/pricing/
- D1 limits: https://developers.cloudflare.com/d1/platform/limits/

Limits can change. Re-check official pricing and product docs before any resource creation or release.

## Hard safeguards

1. Never select a paid Workers plan or paid add-on.
2. Never attach a payment method or enable billing on the owner's behalf.
3. Never enable a model that requires paid billing.
4. Never auto-upgrade, auto-retry through a paid provider, or silently use a paid fallback.
5. Stop inference when the daily free allocation is exhausted or cannot be verified.
6. Pause queue dispatch when the free operations budget is exhausted; preserve tasks in D1.
7. Prefer manual task assignment and deterministic workflows when AI is unavailable.
8. Expose quota status and blocked reasons to the owner.
9. Add a configurable safety margin below published quotas.
10. Record any feature that cannot be delivered at $0 as blocked, not complete.

## No-card / no-extra-service preference

Do not assume R2, paid email, external vector databases, hosted observability, paid auth, or a paid AI account is available. The first release must not require them.

## Cost acceptance test

A release is not zero-cost compliant unless:
- every deployed product is on a free plan;
- no billing upgrade or paid add-on is enabled;
- every AI model used is verified free eligible;
- quota exhaustion causes a safe stop;
- no workflow can trigger paid usage without explicit owner approval;
- documentation lists the exact remaining free-tier constraints.
