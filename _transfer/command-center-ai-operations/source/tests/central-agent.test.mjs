import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFile } from "node:fs/promises";

const loadService = async () => {
  const source = await readFile(new URL("../src/operations/central-agent-service.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
};

test("Central Agent schema enforces owner-scoped intakes and non-executable operating boundaries", async () => {
  const sql = await readFile(new URL("../migrations/0016_central_agent_control_plane.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS central_agent_profiles/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS central_agent_intakes/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS central_agent_events/);
  assert.match(sql, /UNIQUE\(owner_id, idempotency_key\)/);
  assert.match(sql, /central_agent_profile_mode_guard/);
  assert.match(sql, /central_agent_profile_update_guard/);
  assert.match(sql, /central_agent_intakes_owner_insert/);
  assert.match(sql, /central_agent_events_owner_insert/);
  assert.match(sql, /central_agent_events_no_update/);
  assert.match(sql, /central_agent_events_no_delete/);
  assert.match(sql, /may_execute_agents":false/);
  assert.match(sql, /may_execute_automations":false/);
  assert.match(sql, /may_call_external_mcp":false/);
  assert.match(sql, /may_use_paid_ai":false/);
});

test("Central Agent task intake is bounded, idempotent, and atomically creates one canonical Task Engine task", async () => {
  const service = await loadService();
  const calls = [];
  const env = { DB: {
    prepare(sql) {
      const statement = { sql, values: [], bind(...values) { this.values = values; return this; },
        async first() {
          calls.push({ kind: "first", sql: this.sql, values: this.values });
          if (this.sql.includes("FROM central_agent_intakes") && this.sql.includes("idempotency_key")) return null;
          if (this.sql.includes("JOIN tasks")) return {
            id: "intake-1", task_id: "task-1", task_title: "Review release plan",
            task_status: "inbox", task_priority: "high"
          };
          return null;
        },
        async run() { calls.push({ kind: "run", sql: this.sql, values: this.values }); return { meta: { changes: 1 } }; }
      };
      return statement;
    },
    async batch(statements) {
      calls.push({ kind: "batch", statements: statements.map((item) => ({ sql: item.sql, values: item.values })) });
      return statements.map(() => ({ meta: { changes: 1 } }));
    }
  }};
  const result = await service.submitCentralAgentIntake(env, "owner-1", "owner-1", {
    title: "Review release plan", requestText: "Review readiness and list remaining blockers.",
    priority: "high", idempotencyKey: "intake-request-001"
  });
  assert.equal(result.task_id, "task-1");
  const batch = calls.find((call) => call.kind === "batch");
  assert.equal(batch.statements.length, 4);
  assert.match(batch.statements[0].sql, /INSERT INTO tasks/);
  assert.match(batch.statements[1].sql, /INSERT INTO task_events/);
  assert.match(batch.statements[2].sql, /INSERT INTO central_agent_intakes/);
  assert.match(batch.statements[3].sql, /INSERT INTO central_agent_events/);
  assert.equal(batch.statements[0].values[1], "owner-1");
  assert.equal(batch.statements[2].values[1], "owner-1");
  await assert.rejects(() => service.submitCentralAgentIntake(env, "owner-1", "owner-1", {
    title: "", requestText: "valid", idempotencyKey: "x"
  }), /central_agent_title_invalid/);
  await assert.rejects(() => service.submitCentralAgentIntake(env, "owner-1", "owner-1", {
    title: "valid", requestText: "", idempotencyKey: "x"
  }), /central_agent_request_invalid/);
});

test("Central Agent context assembly is owner-scoped, bounded, and read-only", async () => {
  const service = await loadService();
  const queries = [];
  const env = { DB: {
    prepare(sql) {
      const statement = { sql, values: [], bind(...values) { this.values = values; return this; },
        async all() { queries.push({ sql: this.sql, values: this.values }); return { results: [] }; },
        async first() {
          queries.push({ sql: this.sql, values: this.values });
          return {
            owner_id: "owner-1", display_name: "Central Agent", operating_mode: "manual_only",
            system_boundaries_json: JSON.stringify({
              may_create_tasks: true, may_read_owner_context: true, may_assign_agents: false,
              may_execute_agents: false, may_execute_automations: false,
              may_call_external_mcp: false, may_use_paid_ai: false
            })
          };
        },
        async run() { return { meta: { changes: 1 } }; }
      };
      return statement;
    }
  }};
  const result = await service.getCentralAgentContext(env, "owner-1");
  assert.equal(result.profile.operating_mode, "manual_only");
  assert.equal(result.execution.enabled, false);
  assert.equal(result.execution.paid_ai_enabled, false);
  assert.equal(result.execution.external_mcp_enabled, false);
  assert.equal(result.execution.agent_dispatch_enabled, false);
  assert.ok(queries.every((query) => query.values.includes("owner-1")));
  assert.ok(queries.filter((query) => query.sql.trimStart().startsWith("SELECT")).every((query) => /WHERE owner_id = \?/.test(query.sql)));
});

test("Central Agent API exposes context and intake only, without autonomous execution routes", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  assert.ok(api.includes("/api/central-agent/overview"));
  assert.ok(api.includes("/api/central-agent/intakes"));
  assert.match(api, /submitCentralAgentIntake/);
  assert.doesNotMatch(api, /executeCentralAgent|dispatchCentralAgent|invokeCentralAgentModel/);
});


test("Central Agent mobile workspace exposes task intake and canonical context without execution controls", async () => {
  const [html, app, appSource, styles, styleSource] = await Promise.all([
    readFile(new URL("../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../public/app.js", import.meta.url), "utf8"),
    readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8"),
    readFile(new URL("../public/styles.css", import.meta.url), "utf8"),
    readFile(new URL("../src/assets/styles.css.txt", import.meta.url), "utf8")
  ]);
  assert.match(html, /data-view="central-agent"/);
  assert.match(html, /id="central-agent-section"/);
  assert.match(html, /id="central-agent-intake-form"/);
  assert.match(html, /id="central-agent-context"/);
  assert.match(app, /loadCentralAgent/);
  assert.match(app, /idempotency_key: crypto\.randomUUID\(\)/);
  assert.match(app, /\/api\/central-agent\/intakes/);
  assert.equal(app, appSource, "public application bundle must match its canonical source");
  assert.match(styles, /\.central-agent-intake-form/);
  assert.equal(styles, styleSource, "public stylesheet must match its canonical source");
});
