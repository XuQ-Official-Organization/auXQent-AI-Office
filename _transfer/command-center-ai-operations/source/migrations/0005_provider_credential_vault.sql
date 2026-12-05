PRAGMA foreign_keys = ON;

-- Provider credentials are encrypted by the Worker before they reach D1.
-- The encryption key exists only as PROVIDER_CREDENTIAL_ENCRYPTION_KEY in
-- the Worker secret store. Never store plaintext credentials in this table.
CREATE TABLE IF NOT EXISTS provider_credentials (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE CASCADE,
  ciphertext_b64 TEXT NOT NULL CHECK(length(ciphertext_b64) BETWEEN 24 AND 24000),
  iv_b64 TEXT NOT NULL CHECK(length(iv_b64) = 16),
  algorithm TEXT NOT NULL DEFAULT 'AES-256-GCM' CHECK(algorithm = 'AES-256-GCM'),
  key_version INTEGER NOT NULL DEFAULT 1 CHECK(key_version >= 1),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, connection_id)
);

CREATE INDEX IF NOT EXISTS idx_provider_credentials_owner_connection
  ON provider_credentials(owner_id, connection_id);

CREATE TRIGGER IF NOT EXISTS provider_credentials_owner_insert
BEFORE INSERT ON provider_credentials
WHEN NOT EXISTS (
  SELECT 1 FROM provider_connections
  WHERE id = NEW.connection_id AND owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'provider credential owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS provider_credentials_owner_update
BEFORE UPDATE OF owner_id, connection_id ON provider_credentials
WHEN NOT EXISTS (
  SELECT 1 FROM provider_connections
  WHERE id = NEW.connection_id AND owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'provider credential owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS provider_connection_credential_ref_insert
BEFORE INSERT ON provider_connections
WHEN NEW.credential_ref IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM provider_credentials
  WHERE id = NEW.credential_ref
    AND owner_id = NEW.owner_id
    AND connection_id = NEW.id
)
BEGIN
  SELECT RAISE(ABORT, 'provider credential reference mismatch');
END;

CREATE TRIGGER IF NOT EXISTS provider_connection_credential_ref_update
BEFORE UPDATE OF credential_ref, owner_id ON provider_connections
WHEN NEW.credential_ref IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM provider_credentials
  WHERE id = NEW.credential_ref
    AND owner_id = NEW.owner_id
    AND connection_id = NEW.id
)
BEGIN
  SELECT RAISE(ABORT, 'provider credential reference mismatch');
END;

CREATE TRIGGER IF NOT EXISTS provider_credentials_clear_connection_ref
AFTER DELETE ON provider_credentials
BEGIN
  UPDATE provider_connections
  SET credential_ref = NULL, updated_at = CURRENT_TIMESTAMP
  WHERE id = OLD.connection_id
    AND owner_id = OLD.owner_id
    AND credential_ref = OLD.id;
END;
