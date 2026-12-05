PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS knowledge_documents (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 160),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 2000),
  content TEXT NOT NULL DEFAULT '' CHECK(length(content) <= 50000),
  source_type TEXT NOT NULL DEFAULT 'note' CHECK(source_type IN ('note','link')),
  source_url TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')),
  tags_json TEXT NOT NULL DEFAULT '[]',
  current_version INTEGER NOT NULL DEFAULT 1 CHECK(current_version >= 1),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_knowledge_owner_status
  ON knowledge_documents(owner_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_knowledge_owner_type
  ON knowledge_documents(owner_id, source_type, updated_at DESC);

CREATE TABLE IF NOT EXISTS knowledge_versions (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  document_id TEXT NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK(version_number >= 1),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK(source_type IN ('note','link')),
  source_url TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, document_id, version_number)
);
CREATE INDEX IF NOT EXISTS idx_knowledge_versions_owner_document
  ON knowledge_versions(owner_id, document_id, version_number DESC);

CREATE TABLE IF NOT EXISTS knowledge_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  document_id TEXT NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(length(event_type) BETWEEN 1 AND 80),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_knowledge_events_owner_document
  ON knowledge_events(owner_id, document_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS knowledge_documents_owner_immutable
BEFORE UPDATE OF owner_id ON knowledge_documents
WHEN NEW.owner_id <> OLD.owner_id
BEGIN
  SELECT RAISE(ABORT, 'knowledge document owner is immutable');
END;

CREATE TRIGGER IF NOT EXISTS knowledge_versions_owner_insert
BEFORE INSERT ON knowledge_versions
WHEN NOT EXISTS (
  SELECT 1 FROM knowledge_documents d WHERE d.id = NEW.document_id AND d.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'knowledge version owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS knowledge_versions_no_update
BEFORE UPDATE ON knowledge_versions
BEGIN
  SELECT RAISE(ABORT, 'knowledge versions are append-only');
END;

CREATE TRIGGER IF NOT EXISTS knowledge_versions_no_delete
BEFORE DELETE ON knowledge_versions
BEGIN
  SELECT RAISE(ABORT, 'knowledge versions are append-only');
END;

CREATE TRIGGER IF NOT EXISTS knowledge_events_owner_insert
BEFORE INSERT ON knowledge_events
WHEN NOT EXISTS (
  SELECT 1 FROM knowledge_documents d WHERE d.id = NEW.document_id AND d.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'knowledge event owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS knowledge_events_no_update
BEFORE UPDATE ON knowledge_events
BEGIN
  SELECT RAISE(ABORT, 'knowledge events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS knowledge_events_no_delete
BEFORE DELETE ON knowledge_events
BEGIN
  SELECT RAISE(ABORT, 'knowledge events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS knowledge_versions_match_current_version
BEFORE INSERT ON knowledge_versions
WHEN NOT EXISTS (
  SELECT 1 FROM knowledge_documents d
  WHERE d.id = NEW.document_id AND d.owner_id = NEW.owner_id AND d.current_version = NEW.version_number
)
BEGIN
  SELECT RAISE(ABORT, 'knowledge version number mismatch');
END;
