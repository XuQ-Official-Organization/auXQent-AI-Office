import type { Env } from "../types";
import { createTask, type TaskPriority, type TaskRecord } from "./task-service";

export interface TaskTemplate {
  id: string;
  title: string;
  description: string;
  priority: TaskPriority;
  due_offset_days: number | null;
  created_from_task_id: string | null;
  created_at: string;
  updated_at: string;
}
export interface TaskComment {
  id: string;
  task_id: string;
  actor_id: string;
  body: string;
  created_at: string;
}

export async function listTaskTemplates(env: Env, ownerId: string): Promise<TaskTemplate[]> {
  const result = await env.DB.prepare(
    "SELECT id, title, description, priority, due_offset_days, created_from_task_id, created_at, updated_at FROM task_templates WHERE owner_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(ownerId).all<TaskTemplate>();
  return result.results;
}

export async function createTaskTemplateFromTask(
  env: Env, ownerId: string, taskId: string, dueOffsetDays: number | null
): Promise<TaskTemplate> {
  if (dueOffsetDays !== null && (!Number.isInteger(dueOffsetDays) || dueOffsetDays < 0 || dueOffsetDays > 365)) {
    throw new Error("task_template_due_offset_invalid");
  }
  const task = await env.DB.prepare(
    "SELECT id, title, description, priority FROM tasks WHERE id = ? AND owner_id = ?"
  ).bind(taskId, ownerId).first<{ id: string; title: string; description: string; priority: TaskPriority }>();
  if (!task) throw new Error("task_template_source_not_found");
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO task_templates (id, owner_id, title, description, priority, due_offset_days, created_from_task_id) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, ownerId, task.title, task.description, task.priority, dueOffsetDays, task.id).run();
  const template = await env.DB.prepare(
    "SELECT id, title, description, priority, due_offset_days, created_from_task_id, created_at, updated_at FROM task_templates WHERE id = ? AND owner_id = ?"
  ).bind(id, ownerId).first<TaskTemplate>();
  if (!template) throw new Error("task_template_create_failed");
  return template;
}

export async function createTaskFromTemplate(
  env: Env, ownerId: string, actorId: string, templateId: string, workspaceId: string | null
): Promise<TaskRecord> {
  const template = await env.DB.prepare(
    "SELECT title, description, priority, due_offset_days FROM task_templates WHERE id = ? AND owner_id = ?"
  ).bind(templateId, ownerId).first<Pick<TaskTemplate, "title" | "description" | "priority" | "due_offset_days">>();
  if (!template) throw new Error("task_template_not_found");
  let dueAt: string | null = null;
  if (template.due_offset_days !== null) {
    const due = new Date();
    due.setUTCDate(due.getUTCDate() + template.due_offset_days);
    dueAt = due.toISOString();
  }
  return createTask(env, ownerId, actorId, {
    title: template.title,
    description: template.description,
    priority: template.priority,
    workspaceId,
    dueAt
  });
}

export async function deleteTaskTemplate(env: Env, ownerId: string, templateId: string): Promise<boolean> {
  const result = await env.DB.prepare(
    "DELETE FROM task_templates WHERE id = ? AND owner_id = ?"
  ).bind(templateId, ownerId).run();
  return (result.meta?.changes ?? 0) === 1;
}

export async function listTaskComments(env: Env, ownerId: string, taskId: string): Promise<TaskComment[]> {
  const result = await env.DB.prepare(
    "SELECT id, task_id, actor_id, body, created_at FROM task_comments WHERE owner_id = ? AND task_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(ownerId, taskId).all<TaskComment>();
  return result.results;
}

export async function createTaskComment(
  env: Env, ownerId: string, actorId: string, taskId: string, bodyInput: string
): Promise<TaskComment> {
  const body = bodyInput.trim();
  if (body.length < 1 || body.length > 2000) throw new Error("task_comment_body_invalid");
  const task = await env.DB.prepare(
    "SELECT id FROM tasks WHERE id = ? AND owner_id = ?"
  ).bind(taskId, ownerId).first<{ id: string }>();
  if (!task) throw new Error("task_comment_task_not_found");
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO task_comments (id, owner_id, task_id, actor_id, body) VALUES (?, ?, ?, ?, ?)"
    ).bind(id, ownerId, taskId, actorId, body),
    env.DB.prepare(
      "INSERT INTO task_events (id, owner_id, task_id, actor_id, event_type, details_json) VALUES (?, ?, ?, ?, 'task.comment.added', ?)"
    ).bind(crypto.randomUUID(), ownerId, taskId, actorId, JSON.stringify({ comment_id: id }))
  ]);
  const comment = await env.DB.prepare(
    "SELECT id, task_id, actor_id, body, created_at FROM task_comments WHERE id = ? AND owner_id = ? AND task_id = ?"
  ).bind(id, ownerId, taskId).first<TaskComment>();
  if (!comment) throw new Error("task_comment_create_failed");
  return comment;
}
