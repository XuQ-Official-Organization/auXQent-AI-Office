PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 160),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')),
  context_type TEXT CHECK(context_type IS NULL OR context_type IN ('task','ai_office','orchestration_plan')),
  context_id TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK((context_type IS NULL AND context_id IS NULL) OR (context_type IS NOT NULL AND context_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_conversations_owner_status ON conversations(owner_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS conversation_participants (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  participant_type TEXT NOT NULL CHECK(participant_type IN ('owner','agent')),
  participant_id TEXT NOT NULL,
  participant_role TEXT NOT NULL DEFAULT 'member' CHECK(participant_role IN ('owner','member')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','left')),
  last_read_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, conversation_id, participant_type, participant_id)
);
CREATE INDEX IF NOT EXISTS idx_conversation_participants_owner ON conversation_participants(owner_id, participant_id, status);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_type TEXT NOT NULL CHECK(sender_type IN ('owner','agent')),
  sender_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 8000),
  reply_to_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_messages_owner_conversation_time ON messages(owner_id, conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS conversation_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(length(event_type) BETWEEN 1 AND 80),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_conversation_events_owner_time ON conversation_events(owner_id, conversation_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS conversations_identity_immutable
BEFORE UPDATE OF id, owner_id, created_by, context_type, context_id ON conversations
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.created_by <> OLD.created_by
  OR NEW.context_type IS NOT OLD.context_type OR NEW.context_id IS NOT OLD.context_id
BEGIN
  SELECT RAISE(ABORT, 'conversation identity and context are immutable');
END;

CREATE TRIGGER IF NOT EXISTS conversation_context_owner_insert
BEFORE INSERT ON conversations
WHEN (NEW.context_type = 'task' AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = NEW.context_id AND t.owner_id = NEW.owner_id))
  OR (NEW.context_type = 'ai_office' AND NOT EXISTS (SELECT 1 FROM ai_offices o WHERE o.id = NEW.context_id AND o.owner_id = NEW.owner_id))
  OR (NEW.context_type = 'orchestration_plan' AND NOT EXISTS (SELECT 1 FROM orchestration_plans p WHERE p.id = NEW.context_id AND p.owner_id = NEW.owner_id))
BEGIN
  SELECT RAISE(ABORT, 'conversation context owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS conversation_participants_owner_insert
BEFORE INSERT ON conversation_participants
WHEN NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = NEW.conversation_id AND c.owner_id = NEW.owner_id)
  OR (NEW.participant_type = 'owner' AND NEW.participant_id <> NEW.owner_id)
  OR (NEW.participant_type = 'agent' AND NOT EXISTS (
    SELECT 1 FROM agent_profiles a WHERE a.id = NEW.participant_id AND a.owner_id = NEW.owner_id
  ))
BEGIN
  SELECT RAISE(ABORT, 'conversation participant owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS conversation_participants_status_transition
BEFORE UPDATE OF status ON conversation_participants
WHEN NOT (NEW.status = OLD.status OR (OLD.status = 'active' AND NEW.status = 'left') OR (OLD.status = 'left' AND NEW.status = 'active'))
BEGIN
  SELECT RAISE(ABORT, 'invalid conversation participant transition');
END;

CREATE TRIGGER IF NOT EXISTS messages_owner_insert
BEFORE INSERT ON messages
WHEN NOT EXISTS (
  SELECT 1 FROM conversations c
  JOIN conversation_participants p ON p.conversation_id = c.id AND p.owner_id = c.owner_id
  WHERE c.id = NEW.conversation_id AND c.owner_id = NEW.owner_id AND c.status = 'active'
    AND p.participant_type = NEW.sender_type AND p.participant_id = NEW.sender_id AND p.status = 'active'
)
BEGIN
  SELECT RAISE(ABORT, 'message sender is not an active conversation participant');
END;

CREATE TRIGGER IF NOT EXISTS messages_reply_owner_insert
BEFORE INSERT ON messages
WHEN NEW.reply_to_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM messages parent
  WHERE parent.id = NEW.reply_to_id AND parent.owner_id = NEW.owner_id
    AND parent.conversation_id = NEW.conversation_id
)
BEGIN
  SELECT RAISE(ABORT, 'message reply target owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS messages_no_update
BEFORE UPDATE ON messages
BEGIN
  SELECT RAISE(ABORT, 'messages are immutable');
END;

CREATE TRIGGER IF NOT EXISTS messages_no_delete
BEFORE DELETE ON messages
WHEN EXISTS (SELECT 1 FROM conversations c WHERE c.id = OLD.conversation_id)
BEGIN
  SELECT RAISE(ABORT, 'messages are immutable');
END;

CREATE TRIGGER IF NOT EXISTS conversation_events_owner_insert
BEFORE INSERT ON conversation_events
WHEN NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = NEW.conversation_id AND c.owner_id = NEW.owner_id)
BEGIN
  SELECT RAISE(ABORT, 'conversation event owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS conversation_events_no_update
BEFORE UPDATE ON conversation_events
BEGIN
  SELECT RAISE(ABORT, 'conversation events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS conversation_events_no_delete
BEFORE DELETE ON conversation_events
WHEN EXISTS (SELECT 1 FROM conversations c WHERE c.id = OLD.conversation_id)
BEGIN
  SELECT RAISE(ABORT, 'conversation events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS conversation_message_activity
AFTER INSERT ON messages
BEGIN
  UPDATE conversations SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.conversation_id AND owner_id = NEW.owner_id;
  INSERT INTO conversation_events (id, owner_id, conversation_id, actor_id, event_type, details_json)
  VALUES (lower(hex(randomblob(16))), NEW.owner_id, NEW.conversation_id, NEW.sender_id, 'messenger.message.sent',
    json_object('message_id', NEW.id, 'sender_type', NEW.sender_type));
END;
