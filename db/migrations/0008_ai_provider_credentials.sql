-- Provider credential vault foundation.
-- Credentials remain inactive until a provider is explicitly selected and enabled.
-- The application stores ciphertext only; the encryption key is a Worker secret.
CREATE TABLE ai_provider_credentials (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
  credential_kind TEXT NOT NULL CHECK (credential_kind IN ('api_key','oauth_refresh_token','installation_reference')),
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1 CHECK (key_version > 0),
  status TEXT NOT NULL DEFAULT 'disabled' CHECK (status IN ('disabled','configured','revoked')),
  created_by TEXT REFERENCES members(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (organization_id, provider_id, credential_kind)
);

CREATE INDEX idx_ai_provider_credentials_org_provider
  ON ai_provider_credentials (organization_id, provider_id);

CREATE TRIGGER ai_provider_credentials_org_insert
BEFORE INSERT ON ai_provider_credentials
WHEN NOT EXISTS (
  SELECT 1 FROM ai_providers p
  WHERE p.id = NEW.provider_id AND p.organization_id = NEW.organization_id
)
BEGIN
  SELECT RAISE(ABORT, 'provider credential organization mismatch');
END;

CREATE TRIGGER ai_provider_credentials_org_update
BEFORE UPDATE OF organization_id, provider_id ON ai_provider_credentials
WHEN NOT EXISTS (
  SELECT 1 FROM ai_providers p
  WHERE p.id = NEW.provider_id AND p.organization_id = NEW.organization_id
)
BEGIN
  SELECT RAISE(ABORT, 'provider credential organization mismatch');
END;
