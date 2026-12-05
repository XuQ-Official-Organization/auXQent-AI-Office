import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Security threat model records assets, trust boundaries, controls, residual risks, and release gates", async () => {
  const threatModel = await readFile(new URL("../docs/THREAT_MODEL.md", import.meta.url), "utf8");
  for (const topic of ["Assets and impact", "Trust boundaries", "IDOR", "CSRF", "XSS", "SQL injection", "SSRF", "Approval replay", "Supply-chain compromise", "High-risk execution policy", "Release security gates"]) {
    assert.ok(threatModel.includes(topic), "Threat model missing: " + topic);
  }
  assert.match(threatModel, /No claim of compliance certification or independent penetration testing/);
});

test("Sensitive AI, MCP, and Automation execution remain disabled at database and API boundaries", async () => {
  const [ai, mcp, automation, api] = await Promise.all([
    readFile(new URL("../migrations/0020_ai_provider_control_plane.sql", import.meta.url), "utf8"),
    readFile(new URL("../migrations/0021_mcp_registry.sql", import.meta.url), "utf8"),
    readFile(new URL("../migrations/0019_automation_planning.sql", import.meta.url), "utf8"),
    readFile(new URL("../src/api.ts", import.meta.url), "utf8")
  ]);
  assert.match(ai, /paid_ai_enabled INTEGER NOT NULL DEFAULT 0 CHECK\(paid_ai_enabled = 0\)/);
  assert.match(ai, /model_execution_enabled INTEGER NOT NULL DEFAULT 0 CHECK\(model_execution_enabled = 0\)/);
  assert.match(mcp, /external_execution_enabled INTEGER NOT NULL DEFAULT 0 CHECK\(external_execution_enabled = 0\)/);
  assert.match(mcp, /enabled INTEGER NOT NULL DEFAULT 0 CHECK\(enabled = 0\)/);
  assert.match(automation, /CHECK\(execution_mode = 'dry_run'\)/);
  assert.match(automation, /CHECK\(enabled = 0\)/);
  assert.doesNotMatch(api, /\/api\/mcp\/tools\/[\w-]+\/execute/);
  assert.doesNotMatch(api, /\/api\/ai\/invoke/);
  assert.doesNotMatch(api, /\/api\/automations\/[\w-]+\/execute/);
});

test("Shared action execution gate and approval service bind approvals to exact owner, actor, action, target, expiry, and one-time consumption", async () => {
  const [gate, policy, approval] = await Promise.all([
    readFile(new URL("../src/operations/action-execution-gate.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/operations/action-policy.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/operations/approval-service.ts", import.meta.url), "utf8")
  ]);
  for (const field of ["ownerId", "actorId", "approvalId", "action", "targetId", "approverId"]) assert.ok(gate.includes(field));
  assert.ok(gate.includes("consumeApproval"));
  assert.ok(gate.includes("consumedAt"));
  assert.ok(policy.includes("approval_expired"));
  assert.ok(policy.includes("production_writes_disabled"));
  assert.ok(policy.includes("external_execution_disabled"));
  assert.ok(approval.includes("consumed_at IS NULL"));
  assert.ok(approval.includes("expires_at > ?"));
  assert.ok(approval.includes("approval_already_consumed") || approval.includes("consumeActionApproval"));
});

test("Security-sensitive API surfaces remain owner-derived and no provider or MCP execution route is exposed", async () => {
  const [api, worker] = await Promise.all([
    readFile(new URL("../src/api.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/index.ts", import.meta.url), "utf8")
  ]);
  assert.ok(worker.includes("handleApi(request, env, identity.sub)"));
  assert.ok(api.includes("handleApi(request: Request, env: Env, ownerId: string)"));
  assert.ok(api.includes("createAIProviderConnection(env, ownerId, ownerId"));
  assert.ok(api.includes("storeMCPServerCredential(env, ownerId, ownerId"));
  assert.ok(api.includes("planAutomationRun(env, ownerId, ownerId"));
  assert.doesNotMatch(api, /runInference|invokeModel|executeMCPTool|dispatchAutonomousAgent/);
});
