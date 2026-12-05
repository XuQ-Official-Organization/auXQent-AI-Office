import type { Env } from "../types";

export type KnowledgeStatus = "draft" | "published" | "archived";
export type KnowledgeSourceType = "note" | "link";

export interface KnowledgeDocument {
  id: string;
  owner_id: string;
  title: string;
  description: string;
  content: string;
  source_type: KnowledgeSourceType;
  source_url: string | null;
  status: KnowledgeStatus;
  tags_json: string;
  current_version: number;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeInput {
  title?: string;
  description?: string;
  content?: string;
  sourceType?: KnowledgeSourceType;
  sourceUrl?: string | null;
  status?: KnowledgeStatus;
  tags?: string[];
}

export const KNOWLEDGE_STATUSES = new Set<KnowledgeStatus>(["draft", "published", "archived"]);
export const KNOWLEDGE_SOURCE_TYPES = new Set<KnowledgeSourceType>(["note", "link"]);

export const validateKnowledgeSourceUrl = (value: string | null): string | null => {
  if (!value) return null;
  if (value.length > 2048) throw new Error("knowledge_source_url_invalid");
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("knowledge_source_url_invalid"); }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password) {
    throw new Error("knowledge_source_url_invalid");
  }
  return url.toString();
};

const normalizeTags = (tags: unknown): string[] => {
  if (!Array.isArray(tags)) return [];
  return [...new Set(tags
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim().slice(0, 40))
    .filter(Boolean))].slice(0, 20);
};

export const KNOWLEDGE_STATUS_TRANSITIONS: Record<KnowledgeStatus, readonly KnowledgeStatus[]> = {
  draft: ["published", "archived"],
  published: ["draft", "archived"],
  archived: ["draft"]
};
export const canTransitionKnowledgeStatus = (from: KnowledgeStatus, to: KnowledgeStatus): boolean => from === to || KNOWLEDGE_STATUS_TRANSITIONS[from].includes(to);

const appendKnowledgeEvent = async (
  env: Env, ownerId: string, actorId: string, documentId: string,
  eventType: string, details: Record<string, unknown>
): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO knowledge_events (id, owner_id, document_id, actor_id, event_type, details_json) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), ownerId, documentId, actorId, eventType, JSON.stringify(details)).run();
};

const appendKnowledgeVersion = async (
  env: Env, ownerId: string, actorId: string, document: Pick<KnowledgeDocument,
    "id" | "title" | "description" | "content" | "source_type" | "source_url" | "tags_json" | "current_version">
): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO knowledge_versions (id, owner_id, document_id, version_number, title, description, content, source_type, source_url, tags_json, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    crypto.randomUUID(), ownerId, document.id, document.current_version,
    document.title, document.description, document.content, document.source_type,
    document.source_url, document.tags_json, actorId
  ).run();
};

export async function listKnowledgeDocuments(
  env: Env, ownerId: string, query = "", status?: KnowledgeStatus | null, limit = 100
): Promise<Array<Omit<KnowledgeDocument, "content">>> {
  if (status && !KNOWLEDGE_STATUSES.has(status)) throw new Error("knowledge_status_invalid");
  const safeQuery = query.trim().slice(0, 120);
  const safeLimit = Math.max(1, Math.min(100, Number.isFinite(limit) ? Math.trunc(limit) : 100));
  const pattern = "%" + safeQuery.replace(/[\\%_]/g, "\\$&") + "%";
  const sql = status
    ? "SELECT id, owner_id, title, description, source_type, source_url, status, tags_json, current_version, created_at, updated_at FROM knowledge_documents WHERE owner_id = ? AND status = ? AND (title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\') ORDER BY updated_at DESC LIMIT ?"
    : "SELECT id, owner_id, title, description, source_type, source_url, status, tags_json, current_version, created_at, updated_at FROM knowledge_documents WHERE owner_id = ? AND (? = '' OR title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\') ORDER BY updated_at DESC LIMIT ?";
  const result = status
    ? await env.DB.prepare(sql).bind(ownerId, status, pattern, pattern, pattern, safeLimit).all<Omit<KnowledgeDocument, "content">>()
    : await env.DB.prepare(sql).bind(ownerId, safeQuery, pattern, pattern, pattern, safeLimit).all<Omit<KnowledgeDocument, "content">>();
  return result.results;
}

export async function getKnowledgeDocument(
  env: Env, ownerId: string, documentId: string
): Promise<KnowledgeDocument | null> {
  return await env.DB.prepare("SELECT * FROM knowledge_documents WHERE id = ? AND owner_id = ?")
    .bind(documentId, ownerId).first<KnowledgeDocument>();
}

export async function createKnowledgeDocument(
  env: Env, ownerId: string, actorId: string, input: KnowledgeInput
): Promise<KnowledgeDocument> {
  const title = (input.title ?? "").trim();
  const description = (input.description ?? "").trim();
  const content = input.content ?? "";
  const sourceType = input.sourceType ?? "note";
  const sourceUrl = validateKnowledgeSourceUrl(input.sourceUrl ?? null);
  const tagsJson = JSON.stringify(normalizeTags(input.tags));
  if (title.length < 1 || title.length > 160) throw new Error("knowledge_title_invalid");
  if (description.length > 2000) throw new Error("knowledge_description_invalid");
  if (content.length > 50000) throw new Error("knowledge_content_invalid");
  if (!KNOWLEDGE_SOURCE_TYPES.has(sourceType)) throw new Error("knowledge_source_type_invalid");
  if (sourceType === "link" && !sourceUrl) throw new Error("knowledge_source_url_invalid");
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO knowledge_documents (id, owner_id, title, description, content, source_type, source_url, status, tags_json, current_version) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, 1)"
  ).bind(id, ownerId, title, description, content, sourceType, sourceUrl, tagsJson).run();
  const document = await getKnowledgeDocument(env, ownerId, id);
  if (!document) throw new Error("knowledge_create_failed");
  await appendKnowledgeVersion(env, ownerId, actorId, document);
  await appendKnowledgeEvent(env, ownerId, actorId, id, "knowledge.created", { version: 1, source_type: sourceType });
  return document;
}

export async function updateKnowledgeDocument(
  env: Env, ownerId: string, actorId: string, documentId: string, input: KnowledgeInput
): Promise<KnowledgeDocument | null> {
  const current = await getKnowledgeDocument(env, ownerId, documentId);
  if (!current) return null;
  const title = input.title === undefined ? current.title : input.title.trim();
  const description = input.description === undefined ? current.description : input.description.trim();
  const content = input.content === undefined ? current.content : input.content;
  const sourceType = input.sourceType ?? current.source_type;
  const sourceUrl = input.sourceUrl === undefined ? current.source_url : validateKnowledgeSourceUrl(input.sourceUrl);
  const status = input.status ?? current.status;
  const tagsJson = input.tags === undefined ? current.tags_json : JSON.stringify(normalizeTags(input.tags));
  if (title.length < 1 || title.length > 160) throw new Error("knowledge_title_invalid");
  if (description.length > 2000) throw new Error("knowledge_description_invalid");
  if (content.length > 50000) throw new Error("knowledge_content_invalid");
  if (!KNOWLEDGE_SOURCE_TYPES.has(sourceType)) throw new Error("knowledge_source_type_invalid");
  if (!KNOWLEDGE_STATUSES.has(status)) throw new Error("knowledge_status_invalid");
  if (!canTransitionKnowledgeStatus(current.status, status)) throw new Error("knowledge_status_transition_invalid");
  if (sourceType === "link" && !sourceUrl) throw new Error("knowledge_source_url_invalid");
  const versionChanged = title !== current.title || description !== current.description ||
    content !== current.content || sourceType !== current.source_type ||
    sourceUrl !== current.source_url || tagsJson !== current.tags_json;
  const nextVersion = current.current_version + (versionChanged ? 1 : 0);
  await env.DB.prepare(
    "UPDATE knowledge_documents SET title = ?, description = ?, content = ?, source_type = ?, source_url = ?, status = ?, tags_json = ?, current_version = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ?"
  ).bind(title, description, content, sourceType, sourceUrl, status, tagsJson, nextVersion, documentId, ownerId).run();
  const updated = await getKnowledgeDocument(env, ownerId, documentId);
  if (!updated) return null;
  if (versionChanged) await appendKnowledgeVersion(env, ownerId, actorId, updated);
  if (versionChanged || status !== current.status) {
    await appendKnowledgeEvent(env, ownerId, actorId, documentId, "knowledge.updated", {
      version: nextVersion, status: { from: current.status, to: status }
    });
  }
  return updated;
}

export async function listKnowledgeVersions(
  env: Env, ownerId: string, documentId: string
): Promise<Array<Record<string, unknown>>> {
  const result = await env.DB.prepare(
    "SELECT id, document_id, version_number, title, description, content, source_type, source_url, tags_json, created_by, created_at FROM knowledge_versions WHERE owner_id = ? AND document_id = ? ORDER BY version_number DESC LIMIT 50"
  ).bind(ownerId, documentId).all<Record<string, unknown>>();
  return result.results.map((row) => {
    let tags: unknown = [];
    try { tags = JSON.parse(String(row.tags_json ?? "[]")); } catch { tags = []; }
    return { ...row, tags };
  });
}

export async function listKnowledgeEvents(
  env: Env, ownerId: string, documentId: string
): Promise<Array<Record<string, unknown>>> {
  const result = await env.DB.prepare(
    "SELECT id, actor_id, event_type, details_json, created_at FROM knowledge_events WHERE owner_id = ? AND document_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(ownerId, documentId).all<Record<string, unknown>>();
  return result.results.map((row) => {
    let details: unknown = {};
    try { details = JSON.parse(String(row.details_json ?? "{}")); } catch { details = {}; }
    return { ...row, details };
  });
}
