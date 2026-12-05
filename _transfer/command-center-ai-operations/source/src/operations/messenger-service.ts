import type { Env } from "../types";

export type ConversationContextType = "task" | "ai_office" | "orchestration_plan";
export type ConversationStatus = "active" | "archived";

export async function listConversations(env: Env, ownerId: string): Promise<Array<Record<string, unknown>>> {
  const result = await env.DB.prepare(
    "SELECT c.id, c.title, c.status, c.context_type, c.context_id, c.created_at, c.updated_at, (SELECT m.body FROM messages m WHERE m.owner_id = c.owner_id AND m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message, (SELECT m.created_at FROM messages m WHERE m.owner_id = c.owner_id AND m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message_at, (SELECT COUNT(*) FROM messages m JOIN conversation_participants p ON p.owner_id = m.owner_id AND p.conversation_id = m.conversation_id AND p.participant_type = 'owner' AND p.participant_id = c.owner_id WHERE m.owner_id = c.owner_id AND m.conversation_id = c.id AND m.sender_type = 'agent' AND (p.last_read_at IS NULL OR m.created_at > p.last_read_at)) AS unread_count, (SELECT COUNT(*) FROM conversation_participants p WHERE p.owner_id = c.owner_id AND p.conversation_id = c.id AND p.status = 'active') AS participant_count FROM conversations c WHERE c.owner_id = ? ORDER BY c.updated_at DESC LIMIT 100"
  ).bind(ownerId).all<Record<string, unknown>>();
  return result.results;
}

export async function createConversation(
  env: Env, ownerId: string, actorId: string,
  input: { title: string; contextType?: ConversationContextType | null; contextId?: string | null; agentIds?: string[] }
): Promise<Record<string, unknown>> {
  const title = input.title.trim();
  const contextType = input.contextType ?? null;
  const contextId = input.contextId?.trim() || null;
  const agentIds = [...new Set((input.agentIds ?? []).map((id) => id.trim()).filter(Boolean))];
  if (title.length < 1 || title.length > 160) throw new Error("conversation_title_invalid");
  if ((contextType === null) !== (contextId === null)) throw new Error("conversation_context_invalid");
  if (contextType && !["task", "ai_office", "orchestration_plan"].includes(contextType)) throw new Error("conversation_context_invalid");
  if (agentIds.length > 20 || agentIds.length !== (input.agentIds ?? []).length) throw new Error("conversation_agents_invalid");
  if (contextType && contextId) {
    const table = contextType === "task" ? "tasks" : contextType === "ai_office" ? "ai_offices" : "orchestration_plans";
    const context = await env.DB.prepare("SELECT id FROM " + table + " WHERE id = ? AND owner_id = ?")
      .bind(contextId, ownerId).first<{ id: string }>();
    if (!context) throw new Error("conversation_context_not_found");
  }
  if (agentIds.length) {
    const placeholders = agentIds.map(() => "?").join(",");
    const agents = await env.DB.prepare("SELECT id FROM agent_profiles WHERE owner_id = ? AND id IN (" + placeholders + ")")
      .bind(ownerId, ...agentIds).all<{ id: string }>();
    if (agents.results.length !== agentIds.length) throw new Error("conversation_agent_not_found");
  }
  const id = crypto.randomUUID();
  const statements = [
    env.DB.prepare(
      "INSERT INTO conversations (id, owner_id, title, context_type, context_id, created_by) VALUES (?, ?, ?, ?, ?, ?)"
    ).bind(id, ownerId, title, contextType, contextId, actorId),
    env.DB.prepare(
      "INSERT INTO conversation_participants (id, owner_id, conversation_id, participant_type, participant_id, participant_role) VALUES (?, ?, ?, 'owner', ?, 'owner')"
    ).bind(crypto.randomUUID(), ownerId, id, ownerId),
    ...agentIds.map((agentId) => env.DB.prepare(
      "INSERT INTO conversation_participants (id, owner_id, conversation_id, participant_type, participant_id) VALUES (?, ?, ?, 'agent', ?)"
    ).bind(crypto.randomUUID(), ownerId, id, agentId)),
    env.DB.prepare(
      "INSERT INTO conversation_events (id, owner_id, conversation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, ?, 'messenger.conversation.created', ?)"
    ).bind(crypto.randomUUID(), ownerId, id, actorId, JSON.stringify({ context_type: contextType, context_id: contextId, agent_count: agentIds.length }))
  ];
  await env.DB.batch(statements);
  const conversation = await env.DB.prepare("SELECT * FROM conversations WHERE id = ? AND owner_id = ?")
    .bind(id, ownerId).first<Record<string, unknown>>();
  if (!conversation) throw new Error("conversation_create_failed");
  return conversation;
}

export async function listConversationMessages(
  env: Env, ownerId: string, conversationId: string, limit = 100
): Promise<Array<Record<string, unknown>>> {
  const safeLimit = Math.max(1, Math.min(100, Number.isFinite(limit) ? Math.trunc(limit) : 100));
  const result = await env.DB.prepare(
    "SELECT m.id, m.conversation_id, m.sender_type, m.sender_id, m.body, m.reply_to_id, m.created_at, a.display_name AS sender_name FROM messages m LEFT JOIN agent_profiles a ON a.id = m.sender_id AND a.owner_id = m.owner_id AND m.sender_type = 'agent' WHERE m.owner_id = ? AND m.conversation_id = ? ORDER BY m.created_at ASC, m.id ASC LIMIT ?"
  ).bind(ownerId, conversationId, safeLimit).all<Record<string, unknown>>();
  return result.results.map((message) => ({
    ...message,
    sender_name: message.sender_type === "owner" ? "You" : message.sender_name || "Agent"
  }));
}

export async function sendConversationMessage(
  env: Env, ownerId: string, actorId: string, conversationId: string, bodyInput: string, replyToId?: string | null
): Promise<Record<string, unknown>> {
  const body = bodyInput.trim();
  if (body.length < 1 || body.length > 8000) throw new Error("message_body_invalid");
  const conversation = await env.DB.prepare("SELECT id, status FROM conversations WHERE id = ? AND owner_id = ?")
    .bind(conversationId, ownerId).first<{ id: string; status: ConversationStatus }>();
  if (!conversation) throw new Error("conversation_not_found");
  if (conversation.status !== "active") throw new Error("conversation_archived");
  const participant = await env.DB.prepare(
    "SELECT id FROM conversation_participants WHERE owner_id = ? AND conversation_id = ? AND participant_type = 'owner' AND participant_id = ? AND status = 'active'"
  ).bind(ownerId, conversationId, actorId).first<{ id: string }>();
  if (!participant) throw new Error("conversation_participant_required");
  const replyTo = replyToId?.trim() || null;
  if (replyTo) {
    const parent = await env.DB.prepare("SELECT id FROM messages WHERE id = ? AND owner_id = ? AND conversation_id = ?")
      .bind(replyTo, ownerId, conversationId).first<{ id: string }>();
    if (!parent) throw new Error("message_reply_target_not_found");
  }
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO messages (id, owner_id, conversation_id, sender_type, sender_id, body, reply_to_id) VALUES (?, ?, ?, 'owner', ?, ?, ?)"
  ).bind(id, ownerId, conversationId, actorId, body, replyTo).run();
  const message = await env.DB.prepare("SELECT id, conversation_id, sender_type, sender_id, body, reply_to_id, created_at FROM messages WHERE id = ? AND owner_id = ?")
    .bind(id, ownerId).first<Record<string, unknown>>();
  if (!message) throw new Error("message_send_failed");
  return { ...message, sender_name: "You" };
}

export async function markConversationRead(
  env: Env, ownerId: string, actorId: string, conversationId: string
): Promise<boolean> {
  const result = await env.DB.prepare(
    "UPDATE conversation_participants SET last_read_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE owner_id = ? AND conversation_id = ? AND participant_type = 'owner' AND participant_id = ? AND status = 'active' AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = conversation_id AND c.owner_id = ?)"
  ).bind(ownerId, conversationId, actorId, ownerId).run();
  return (result.meta?.changes ?? 0) === 1;
}

export async function updateConversationStatus(
  env: Env, ownerId: string, actorId: string, conversationId: string, status: ConversationStatus
): Promise<Record<string, unknown> | null> {
  if (!["active", "archived"].includes(status)) throw new Error("conversation_status_invalid");
  const current = await env.DB.prepare("SELECT status FROM conversations WHERE id = ? AND owner_id = ?")
    .bind(conversationId, ownerId).first<{ status: ConversationStatus }>();
  if (!current) return null;
  if (status !== current.status) {
    const result = await env.DB.prepare("UPDATE conversations SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ? AND status = ?")
      .bind(status, conversationId, ownerId, current.status).run();
    if ((result.meta?.changes ?? 0) !== 1) throw new Error("conversation_status_conflict");
    await env.DB.prepare(
      "INSERT INTO conversation_events (id, owner_id, conversation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, ?, 'messenger.conversation.status.changed', ?)"
    ).bind(crypto.randomUUID(), ownerId, conversationId, actorId, JSON.stringify({ from: current.status, to: status })).run();
  }
  return await env.DB.prepare("SELECT * FROM conversations WHERE id = ? AND owner_id = ?")
    .bind(conversationId, ownerId).first<Record<string, unknown>>();
}

export async function listConversationEvents(
  env: Env, ownerId: string, conversationId: string
): Promise<Array<Record<string, unknown>>> {
  const result = await env.DB.prepare(
    "SELECT id, actor_id, event_type, details_json, created_at FROM conversation_events WHERE owner_id = ? AND conversation_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(ownerId, conversationId).all<Record<string, unknown>>();
  return result.results.map((event) => {
    let details: unknown = {};
    try { details = JSON.parse(String(event.details_json ?? "{}")); } catch { details = {}; }
    return { ...event, details };
  });
}
