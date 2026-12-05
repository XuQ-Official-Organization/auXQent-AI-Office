import type { Env } from "../types";
import type { ActionApproval } from "./action-policy";

export type ApprovalRisk =
  | "reversible"
  | "sensitive"
  | "production"
  | "destructive"
  | "external_execution"
  | "paid_ai";
export type ApprovalEnvironment = "production" | "staging" | "development" | "other";

export interface CreateApprovalInput {
  ownerId: string;
  requesterId: string;
  action: string;
  targetType: string;
  targetId: string;
  providerKey?: string | null;
  riskLevel: ApprovalRisk;
  environment: ApprovalEnvironment;
  justification?: string;
  now?: number;
}

const clean = (value: string, max: number): string => value.trim().slice(0, max);
const approvalTtl = (value: number | undefined): number =>
  Number.isFinite(value) ? Math.min(Math.max(Math.trunc(value!), 60_000), 86_400_000) : 900_000;

export async function createActionApproval(env: Env, input: CreateApprovalInput): Promise<string> {
  const ownerId = clean(input.ownerId, 200);
  const requesterId = clean(input.requesterId, 200);
  const action = clean(input.action, 120);
  const targetType = clean(input.targetType, 100);
  const targetId = clean(input.targetId, 240);
  if (!ownerId || !requesterId || !action || !targetType || !targetId ||
      !["reversible", "sensitive", "production", "destructive", "external_execution", "paid_ai"].includes(input.riskLevel) ||
      !["production", "staging", "development", "other"].includes(input.environment)) {
    throw new Error("approval_request_invalid");
  }
  const now = input.now ?? Date.now();
  const id = crypto.randomUUID();
  const requestedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + 86_400_000).toISOString();
  await env.DB.prepare(
    "INSERT INTO action_approvals (id, owner_id, requester_id, action, target_type, target_id, provider_key, risk_level, environment, justification, status, requested_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)"
  ).bind(
    id, ownerId, requesterId, action, targetType, targetId,
    input.providerKey ? clean(input.providerKey, 64) : null,
    input.riskLevel, input.environment, clean(input.justification ?? "", 500),
    requestedAt, expiresAt
  ).run();
  return id;
}

export async function decideActionApproval(
  env: Env,
  input: {
    ownerId: string;
    approverId: string;
    approvalId: string;
    decision: "approved" | "rejected";
    reason?: string;
    now?: number;
    ttlMs?: number;
  }
): Promise<boolean> {
  if (!input.ownerId || input.approverId !== input.ownerId) return false;
  const now = input.now ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const expiresAt = new Date(now + approvalTtl(input.ttlMs)).toISOString();
  const result = await env.DB.prepare(
    "UPDATE action_approvals SET status = ?, approver_id = ?, decided_at = ?, expires_at = ?, decision_reason = ? WHERE id = ? AND owner_id = ? AND status = 'pending' AND expires_at > ?"
  ).bind(
    input.decision, input.approverId, nowIso, expiresAt,
    clean(input.reason ?? "", 500) || null,
    input.approvalId, input.ownerId, nowIso
  ).run();
  return result.meta.changes === 1;
}

export async function getUsableActionApproval(
  env: Env,
  input: {
    ownerId: string;
    actorId: string;
    approverId: string;
    approvalId: string;
    action: string;
    targetId: string;
    now?: number;
  }
): Promise<ActionApproval | null> {
  if (!input.ownerId || input.approverId !== input.ownerId) return null;
  const now = input.now ?? Date.now();
  const row = await env.DB.prepare(
    "SELECT id, owner_id, requester_id, approver_id, action, target_id, decided_at, expires_at, consumed_at FROM action_approvals WHERE id = ? AND owner_id = ? AND requester_id = ? AND approver_id = ? AND action = ? AND target_id = ? AND status = 'approved' AND consumed_at IS NULL AND expires_at > ?"
  ).bind(
    input.approvalId, input.ownerId, input.actorId, input.approverId,
    input.action, input.targetId, new Date(now).toISOString()
  ).first<{
    id: string; owner_id: string; requester_id: string; approver_id: string;
    action: string; target_id: string; decided_at: string; expires_at: string; consumed_at: string | null;
  }>();
  if (!row) return null;
  return {
    id: row.id,
    ownerId: row.owner_id,
    actorId: row.requester_id,
    action: row.action,
    targetId: row.target_id,
    approvedAt: Date.parse(row.decided_at),
    expiresAt: Date.parse(row.expires_at),
    consumedAt: row.consumed_at ? Date.parse(row.consumed_at) : null
  };
}

/**
 * Consume immediately before performing the approved action. The conditional
 * update is the replay guard; a false result means the action must not run.
 */
export async function consumeActionApproval(
  env: Env,
  input: {
    ownerId: string;
    actorId: string;
    approverId: string;
    approvalId: string;
    action: string;
    targetId: string;
    now?: number;
  }
): Promise<boolean> {
  if (!input.ownerId || input.approverId !== input.ownerId) return false;
  const nowIso = new Date(input.now ?? Date.now()).toISOString();
  const result = await env.DB.prepare(
    "UPDATE action_approvals SET status = 'consumed', consumed_at = ?, consumed_by = ? WHERE id = ? AND owner_id = ? AND requester_id = ? AND approver_id = ? AND action = ? AND target_id = ? AND status = 'approved' AND consumed_at IS NULL AND expires_at > ?"
  ).bind(
    nowIso, input.actorId, input.approvalId, input.ownerId, input.actorId,
    input.approverId, input.action, input.targetId, nowIso
  ).run();
  return result.meta.changes === 1;
}
