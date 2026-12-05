import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Messenger schema enforces owner-scoped conversations, participants, immutable messages, and audit events", async () => {
  const sql = await readFile(new URL("../migrations/0018_messenger.sql", import.meta.url), "utf8");
  for (const table of ["conversations", "conversation_participants", "messages", "conversation_events"]) {
    assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS " + table));
  }
  assert.match(sql, /conversations_identity_immutable/);
  assert.match(sql, /conversation_context_owner_insert/);
  assert.match(sql, /conversation_participants_owner_insert/);
  assert.match(sql, /conversation_participants_status_transition/);
  assert.match(sql, /messages_owner_insert/);
  assert.match(sql, /messages_reply_owner_insert/);
  assert.match(sql, /messages_no_update/);
  assert.match(sql, /messages_no_delete/);
  assert.match(sql, /conversation_events_no_update/);
  assert.match(sql, /conversation_events_no_delete/);
  assert.match(sql, /conversation_message_activity/);
  assert.match(sql, /sender_type IN \('owner','agent'\)/);
  assert.match(sql, /body TEXT NOT NULL CHECK\(length\(body\) BETWEEN 1 AND 8000\)/);
  assert.doesNotMatch(sql, /email|sms|webhook|push_token|api_key/i);
});

test("Messenger service keeps all reads owner-scoped and validates canonical context and participant ownership", async () => {
  const source = await readFile(new URL("../src/operations/messenger-service.ts", import.meta.url), "utf8");
  assert.match(source, /WHERE c\.owner_id = \?/);
  assert.match(source, /WHERE owner_id = \?/);
  assert.match(source, /conversation_participants/);
  assert.match(source, /participant_type = 'owner'/);
  assert.match(source, /FROM agent_profiles WHERE owner_id = \?/);
  assert.match(source, /FROM messages WHERE id = \? AND owner_id = \? AND conversation_id = \?/);
  assert.match(source, /INSERT INTO conversations/);
  assert.match(source, /INSERT INTO messages/);
  assert.match(source, /UPDATE conversation_participants SET last_read_at/);
  assert.doesNotMatch(source, /fetch\(|sendEmail|sendSms|pushNotification|dispatchAgent/);
});

test("Messenger API exposes owner-authenticated conversation, message, read, and lifecycle routes", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  for (const route of ["/api/conversations", "conversationMessagesMatch", "conversationReadMatch", "conversationEventsMatch"]) {
    assert.ok(api.includes(route), "Missing Messenger route contract: " + route);
  }
  assert.ok(api.includes("createConversation(env, ownerId, ownerId"));
  assert.ok(api.includes("sendConversationMessage(env, ownerId, ownerId"));
  assert.ok(api.includes("markConversationRead(env, ownerId, ownerId"));
  assert.ok(api.includes("updateConversationStatus(env, ownerId, ownerId"));
});

test("Messenger UI provides internal inbox, canonical context links, immutable thread display, and mobile layout", async () => {
  const [html, app, appSource, styles, styleSource] = await Promise.all([
    readFile(new URL("../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../public/app.js", import.meta.url), "utf8"),
    readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8"),
    readFile(new URL("../public/styles.css", import.meta.url), "utf8"),
    readFile(new URL("../src/assets/styles.css.txt", import.meta.url), "utf8")
  ]);
  assert.ok(html.includes('data-view="messenger"'));
  assert.ok(html.includes('id="messenger-section"'));
  assert.ok(html.includes('id="messenger-create-form"'));
  assert.ok(html.includes('id="messenger-message-form"'));
  assert.ok(html.includes("No external delivery"));
  assert.ok(app.includes("loadMessenger"));
  assert.ok(app.includes("/api/conversations"));
  assert.ok(app.includes("no agent was activated"));
  assert.equal(app, appSource);
  assert.ok(styles.includes(".messenger-layout"));
  assert.equal(styles, styleSource);
});
