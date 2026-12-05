import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFile } from "node:fs/promises";

test("Knowledge schema is owner-scoped and preserves immutable document versions and events", async () => {
  const sql = await readFile(new URL("../migrations/0010_knowledge_library.sql", import.meta.url), "utf8");
  for (const table of ["knowledge_documents", "knowledge_versions", "knowledge_events"]) {
    assert.match(sql, new RegExp("CREATE TABLE IF NOT EXISTS " + table));
  }
  assert.match(sql, /knowledge_documents_owner_immutable/);
  assert.match(sql, /knowledge_versions_owner_insert/);
  assert.match(sql, /knowledge_versions_match_current_version/);
  assert.match(sql, /knowledge_versions_no_update/);
  assert.match(sql, /knowledge_versions_no_delete/);
  assert.match(sql, /knowledge_events_owner_insert/);
  assert.match(sql, /knowledge_events_no_update/);
  assert.match(sql, /knowledge_events_no_delete/);
});

test("Knowledge publication lifecycle and HTTPS reference validation reject unsafe transitions and URLs", async () => {
  const source = await readFile(new URL("../src/operations/knowledge-service.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const service = await import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
  assert.equal(service.canTransitionKnowledgeStatus("draft", "published"), true);
  assert.equal(service.canTransitionKnowledgeStatus("published", "archived"), true);
  assert.equal(service.canTransitionKnowledgeStatus("archived", "draft"), true);
  assert.equal(service.canTransitionKnowledgeStatus("archived", "published"), false);
  assert.equal(service.validateKnowledgeSourceUrl("https://example.com/reference"), "https://example.com/reference");
  assert.throws(() => service.validateKnowledgeSourceUrl("http://example.com"), /knowledge_source_url_invalid/);
  assert.throws(() => service.validateKnowledgeSourceUrl("https://user:pass@example.com"), /knowledge_source_url_invalid/);
  assert.throws(() => service.validateKnowledgeSourceUrl("javascript:alert(1)"), /knowledge_source_url_invalid/);
});

test("Knowledge APIs support bounded 50 KiB content, owner-scoped versions, and safe source links", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  const service = await readFile(new URL("../src/operations/knowledge-service.ts", import.meta.url), "utf8");
  assert.match(api, /path === "\/api\/knowledge"/);
  assert.match(api, /readSmallJson\(request, 60_000\)/);
  assert.match(api, /getKnowledgeDocument\(env, ownerId/);
  assert.match(api, /listKnowledgeVersions\(env, ownerId/);
  assert.match(service, /WHERE id = \? AND owner_id = \?/);
  assert.match(service, /appendKnowledgeVersion/);
  assert.match(service, /LIKE \? ESCAPE/);
  assert.doesNotMatch(service, /fetch\(/);
});

test("Knowledge UI exposes owner-scoped document editing and version history without auto-fetching sources", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8");
  assert.match(html, /data-view="knowledge"/);
  assert.match(html, /id="knowledge-section"/);
  assert.match(html, /id="knowledge-dialog"/);
  assert.match(app, /api\("\/api\/knowledge/);
  assert.match(app, /data-knowledge-versions/);
  assert.match(app, /Open HTTPS reference/);
  assert.doesNotMatch(app, /fetch\(item\.source_url/);
});
