# AI Provider Readiness — Disabled by Default

## Current state

The AI Office already has an organization-scoped provider registry, model registry, owner-only registration UI/API, disabled-by-default provider/model records, and a daily quota reservation foundation. This is configuration metadata only; it does not mean a provider is connected or available for inference.

## Provider-neutral preparation

- Keep provider identity, model capability metadata, credentials, health, routing policy, quotas, and usage accounting behind provider-neutral contracts.
- Provider credentials are encrypted with AES-256-GCM using a 32-byte key supplied only as the Worker secret `PROVIDER_CREDENTIAL_ENCRYPTION_KEY`.
- The vault binds ciphertext to organization, provider, and credential kind with authenticated additional data. A fresh 96-bit IV is generated for every encryption.
- Database rows contain ciphertext, IV, key version, and status only. Plaintext credentials must never enter browser storage, API responses, audit metadata, logs, or source control.
- Missing/invalid encryption key fails closed. Unsupported key versions fail closed.
- Provider and model records remain disabled until a later owner decision. The vault helper is not wired to live provider calls in this phase.

## Deliberately deferred until provider selection

- Vendor-specific OAuth/API-key setup, exact scopes, and account authorization.
- Provider/model discovery and live health checks.
- Runtime inference adapters, routing, retries, and fallback.
- Provider-specific quota interpretation and pricing/budget policy.
- Credential rotation and vendor-side revocation flows that require provider-specific APIs.
- Any live provider request, paid inference, or automatic model activation.

## Activation gates

1. Owner selects the provider and acceptable plan/quota.
2. Security review confirms required scopes and data handling.
3. Owner authorizes Worker secret setup and separately approves credential entry into the owner-only configuration screen.
4. Owner explicitly approves provider connection after the credential has been stored; storage alone never activates a provider.
5. Read-only health/model discovery passes without exposing credentials.
6. Quota, output limits, budget caps, audit redaction, and kill switch tests pass.
7. Provider/model remains disabled until separate explicit activation approval.

No provider is selected by this document. No credentials are configured. No live AI request is made.
