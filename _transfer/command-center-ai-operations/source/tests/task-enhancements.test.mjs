import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Task templates and comments migration enforces owner boundaries and append-only comments", async () => {
  const sql = await readFile(new URL("../migrations/0015_task_templates_comments.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS task_templates/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS task_comments/);
  assert.match(sql, /task_templates_owner_insert/);
  assert.match(sql, /task_comments_owner_insert/);
  assert.match(sql, /task_comments_no_update/);
  assert.match(sql, /task_comments_no_delete/);
  assert.match(sql, /task_comments_no_delete[\s\S]*?WHEN EXISTS \(SELECT 1 FROM tasks t WHERE t.id = OLD.task_id\)/);
  assert.match(sql, /CHECK\(length\(body\) BETWEEN 1 AND 2000\)/);
  // ON DELETE SET NULL must be allowed to detach a template from its deleted source task.
  assert.match(sql, /created_from_task_id IS NOT NULL[\s\S]*?COALESCE\(NEW\.created_from_task_id/);
  assert.match(sql, /created_from_task_id TEXT REFERENCES tasks\(id\) ON DELETE SET NULL/);
});

test("Task template and comment services are owner-scoped and bounded", async () => {
  const service = await readFile(new URL("../src/operations/task-enhancements-service.ts", import.meta.url), "utf8");
  assert.match(service, /WHERE owner_id = \?/);
  assert.match(service, /WHERE id = \? AND owner_id = \?/);
  assert.match(service, /task_template_due_offset_invalid/);
  assert.match(service, /dueOffsetDays < 0 \\|\\| dueOffsetDays > 365/);
  assert.match(service, /task_comment_body_invalid/);
  assert.match(service, /body\.length < 1 \|\| body\.length > 2000/);
  assert.match(service, /task\.comment\.added/);
  assert.match(service, /INSERT INTO task_events/);
});

test("Task template and comment APIs require authenticated owner context and bounded request bodies", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  assert.match(api, /path === "\/api\/task-templates" && request\.method === "GET"/);
  assert.match(api, /path === "\/api\/task-templates" && request\.method === "POST"/);
  assert.match(api, /taskTemplateCreateMatch/);
  assert.match(api, /taskCommentsMatch && request\.method === "GET"/);
  assert.match(api, /taskCommentsMatch && request\.method === "POST"/);
  assert.match(api, /cleanText\(body\.body, 2001\)/);
});


test("Task Engine exposes reusable templates and append-only comments in the workspace UI", async () => {
  const [html, app, canonicalApp, styles] = await Promise.all([
    readFile(new URL("../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../public/app.js", import.meta.url), "utf8"),
    readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8"),
    readFile(new URL("../public/styles.css", import.meta.url), "utf8")
  ]);
  assert.match(html, /id="task-template-list"/);
  assert.match(app, /data-save-task-template/);
  assert.match(app, /data-task-comments/);
  assert.ok(app.includes("/api/task-templates"));
  assert.ok(app.includes("/comments"));
  assert.match(app, /data-task-comment-form/);
  assert.equal(app, canonicalApp, "public app bundle must match its canonical source asset");
  assert.ok(styles.includes(".task-template-section"));
  assert.ok(styles.includes(".task-comment-form"));
});
