import {
  claimNextTask,
  completeClaimedTask,
  failClaimedTask,
  startClaimedTask,
  type TaskQueueDatabase,
  type TaskQueueRow,
} from "./task-queue";
import { validateTaskAction } from "./task-actions";

interface ExistingArtifact {
  contentSha256: string;
}

export interface TaskExecutionTickResult {
  claimed: number;
  completed: number;
  failed: number;
  leaseLost: number;
}

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, "0")).join("");
}

async function executeArtifactAction(
  db: D1Database,
  task: TaskQueueRow,
  now: string,
): Promise<string> {
  if (task.actionSchemaVersion !== 1 || !task.assignedAgentId) {
    throw new Error("TASK_ACTION_SCHEMA_INVALID");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(task.actionPayloadJson);
  } catch {
    throw new Error("TASK_ACTION_PAYLOAD_INVALID");
  }
  const action = validateTaskAction({ actionType: task.actionType, payload: raw });
  if (!action) throw new Error("TASK_ACTION_NOT_ALLOWLISTED");

  const contentHash = toHex(await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(action.payload.content),
  ));
  const executionKey = task.id;
  const artifactId = crypto.randomUUID();
  const provenance = JSON.stringify({
    source: "typed_task_action",
    actionType: action.actionType,
    taskId: task.id,
    attempt: task.attemptCount,
    contentSha256: contentHash,
  });

  const inserted = await db.prepare(`INSERT INTO task_artifacts
      (id, organization_id, task_id, artifact_type, name, text_content,
       content_sha256, provenance_json, created_by_type, created_by_id, execution_key)
    SELECT ?, t.organization_id, t.id, 'text', ?, ?, ?, ?, 'agent', ?, ?
      FROM tasks t
      JOIN organizations o ON o.id = t.organization_id AND o.status = 'active'
      JOIN agents a ON a.id = t.assigned_agent_id
        AND a.organization_id = t.organization_id AND a.status = 'active'
      JOIN agent_capabilities cap ON cap.organization_id = t.organization_id
        AND cap.agent_id = a.id AND cap.capability = 'task.artifact.create_text'
     WHERE t.id = ? AND t.organization_id = ? AND t.assigned_agent_id = ?
       AND t.status = 'running' AND t.lease_owner = ? AND t.lease_expires_at > ?
    ON CONFLICT(organization_id, execution_key) WHERE execution_key IS NOT NULL DO NOTHING
    RETURNING id`).bind(
      artifactId, action.payload.name, action.payload.content, contentHash, provenance,
      task.assignedAgentId, executionKey, task.id, task.organizationId,
      task.assignedAgentId, task.leaseToken, now,
    ).run();

  if ((inserted.meta.changes ?? 0) !== 1) {
    const existing = await db.prepare(
      "SELECT content_sha256 AS contentSha256 FROM task_artifacts WHERE organization_id = ? AND execution_key = ?"
    ).bind(task.organizationId, executionKey).first<ExistingArtifact>();
    if (!existing || existing.contentSha256 !== contentHash) {
      throw new Error("TASK_ACTION_WRITE_DENIED_OR_CONFLICTED");
    }
  }
  return `Created text artifact "${action.payload.name}" (SHA-256 ${contentHash}).`;
}

/**
 * Runs only the built-in artifact.create_text action. Manual tasks, arbitrary
 * code, shell commands, URLs, provider calls, and external MCP tools are never
 * interpreted by this worker.
 */
export async function runTaskExecutionTick(
  database: D1Database,
  organizationId: string,
  workerId: string,
  now = new Date().toISOString(),
  maxTasks = 5,
  clock: () => string = () => new Date().toISOString(),
): Promise<TaskExecutionTickResult> {
  if (!organizationId || organizationId.length > 128 || !workerId || workerId.length > 128 ||
      !Number.isFinite(Date.parse(now)) || !Number.isInteger(maxTasks) || maxTasks < 1 || maxTasks > 10) {
    throw new Error("Task execution tick input is invalid.");
  }
  const queue = database as unknown as TaskQueueDatabase;
  const result: TaskExecutionTickResult = { claimed: 0, completed: 0, failed: 0, leaseLost: 0 };

  for (let index = 0; index < maxTasks; index += 1) {
    const claimTime = clock();
    const task = await claimNextTask(queue, organizationId, workerId, claimTime, 60);
    if (!task) break;
    result.claimed += 1;

    const started = await startClaimedTask(queue, organizationId, task.leaseToken, clock());
    if (!started) {
      result.leaseLost += 1;
      continue;
    }

    try {
      const summary = await executeArtifactAction(database, task, clock());
      const completed = await completeClaimedTask(queue, organizationId, task.leaseToken, summary, clock());
      if (!completed) {
        result.leaseLost += 1;
        continue;
      }
      result.completed += 1;
    } catch (cause) {
      const code = cause instanceof Error && /^[A-Z0-9_]{1,80}$/.test(cause.message)
        ? cause.message : "TASK_ACTION_FAILED";
      const failed = await failClaimedTask(
        queue, organizationId, task.leaseToken, code,
        "The typed task action could not be completed.",
        clock(), 30,
      );
      if (failed) result.failed += 1;
      else result.leaseLost += 1;
    }
  }
  return result;
}
