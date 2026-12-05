import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFile } from "node:fs/promises";

const loadGate = async () => {
  const source = await readFile(new URL("../src/operations/action-execution-gate.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
};

const baseInput = (overrides = {}) => ({
  ownerId: "owner-1",
  actorId: "agent-1",
  connectionOwnerId: "owner-1",
  connectionStatus: "connected",
  grantedCapabilities: ["workers:write"],
  requiredCapability: "workers:write",
  action: "worker.update",
  targetId: "worker-1",
  risk: "sensitive",
  environment: "development",
  approverId: "owner-1",
  flags: {
    stagingWritesEnabled: false,
    productionWritesEnabled: false,
    externalExecutionEnabled: false,
    paidAiEnabled: false
  },
  now: 1_800_000_000_000,
  ...overrides
});

const approval = (overrides = {}) => ({
  id: "approval-1",
  ownerId: "owner-1",
  actorId: "agent-1",
  action: "worker.update",
  targetId: "worker-1",
  approvedAt: 1_799_999_000_000,
  expiresAt: 1_800_001_000_000,
  consumedAt: null,
  ...overrides
});

const allowed = () => ({ allowed: true, reasonCode: "allowed_approved_action" });
const denied = (reasonCode) => ({ allowed: false, reasonCode });

test("read actions do not look up or consume approvals", async () => {
  const { authorizeActionExecution } = await loadGate();
  const calls = [];
  const result = await authorizeActionExecution(baseInput({ risk: "read" }), {
    evaluate(input) { calls.push(["evaluate", input]); return { allowed: true, reasonCode: "allowed_read" }; },
    async getApproval(input) { calls.push(["get", input]); return null; },
    async consumeApproval(input) { calls.push(["consume", input]); return true; }
  });
  assert.deepEqual(result, { allowed: true, reasonCode: "allowed_read" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "evaluate");
  assert.equal(calls[0][1].approval, null);
});

test("non-read actions without an approval ID fail closed without consuming", async () => {
  const { authorizeActionExecution } = await loadGate();
  const calls = [];
  const result = await authorizeActionExecution(baseInput(), {
    evaluate(input) { calls.push(["evaluate", input]); return denied("explicit_approval_required"); },
    async getApproval(input) { calls.push(["get", input]); return approval(); },
    async consumeApproval(input) { calls.push(["consume", input]); return true; }
  });
  assert.deepEqual(result, denied("explicit_approval_required"));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "evaluate");
});

test("a valid exact-target approval is consumed once before authorization returns", async () => {
  const { authorizeActionExecution } = await loadGate();
  const calls = [];
  const result = await authorizeActionExecution(baseInput({ approvalId: "approval-1" }), {
    evaluate(input) { calls.push(["evaluate", input]); return input.approval ? allowed() : denied("explicit_approval_required"); },
    async getApproval(input) { calls.push(["get", input]); return approval(); },
    async consumeApproval(input) { calls.push(["consume", input]); return true; }
  });
  assert.deepEqual(result, allowed());
  assert.deepEqual(calls.map(call => call[0]), ["get", "evaluate", "consume"]);
  assert.equal(calls[0][1].ownerId, "owner-1");
  assert.equal(calls[0][1].actorId, "agent-1");
  assert.equal(calls[0][1].action, "worker.update");
  assert.equal(calls[0][1].targetId, "worker-1");
});

test("missing, mismatched, or expired approvals are never consumed", async () => {
  const { authorizeActionExecution } = await loadGate();
  for (const record of [
    null,
    approval({ targetId: "different-worker" }),
    approval({ expiresAt: 1_799_999_999_999 })
  ]) {
    let consumeCalls = 0;
    const result = await authorizeActionExecution(baseInput({ approvalId: "approval-1" }), {
      evaluate(input) {
        return input.approval?.targetId === "worker-1" && input.approval.expiresAt > input.now
          ? allowed()
          : denied("approval_mismatch");
      },
      async getApproval() { return record; },
      async consumeApproval() { consumeCalls++; return true; }
    });
    assert.equal(result.allowed, false);
    assert.equal(consumeCalls, 0);
  }
});

test("a concurrent/replayed approval consumption failure denies the action", async () => {
  const { authorizeActionExecution } = await loadGate();
  const result = await authorizeActionExecution(baseInput({ approvalId: "approval-1" }), {
    evaluate(input) {
      return input.approval?.consumedAt === null ? allowed() : denied("approval_already_consumed");
    },
    async getApproval() { return approval(); },
    async consumeApproval() { return false; }
  });
  assert.deepEqual(result, denied("approval_already_consumed"));
});

test("provider ownership and disabled production/external/paid-AI flags remain policy-denied", async () => {
  const { authorizeActionExecution } = await loadGate();
  const scenarios = [
    baseInput({ connectionOwnerId: "other-owner", approvalId: "approval-1" }),
    baseInput({ environment: "production", risk: "production", approvalId: "approval-1" }),
    baseInput({ risk: "external_execution", approvalId: "approval-1" }),
    baseInput({ risk: "paid_ai", approvalId: "approval-1" })
  ];
  for (const input of scenarios) {
    let consumed = 0;
    const result = await authorizeActionExecution(input, {
      evaluate() { return denied("policy_blocked"); },
      async getApproval() { return approval(); },
      async consumeApproval() { consumed++; return true; }
    });
    assert.equal(result.allowed, false);
    assert.equal(consumed, 0);
  }
});
