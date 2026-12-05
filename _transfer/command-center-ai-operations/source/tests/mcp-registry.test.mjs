import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("MCP policy and registry enforce disabled execution and bounded server/tool metadata", async () => {
  const sql = await readFile(new URL("../migrations/0021_mcp_registry.sql", import.meta.url), "utf8");
  for (const table of ["mcp_policy", "mcp_servers", "mcp_server_credentials", "mcp_tools", "mcp_events"]) {
    assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS " + table));
  }
  assert.match(sql, /external_execution_enabled INTEGER NOT NULL DEFAULT 0 CHECK\(external_execution_enabled = 0\)/);
  assert.match(sql, /tool_execution_enabled INTEGER NOT NULL DEFAULT 0 CHECK\(tool_execution_enabled = 0\)/);
  assert.match(sql, /execution_enabled INTEGER NOT NULL DEFAULT 0 CHECK\(execution_enabled = 0\)/);
  assert.match(sql, /enabled INTEGER NOT NULL DEFAULT 0 CHECK\(enabled = 0\)/);
  assert.match(sql, /mcp_policy_guard_insert/);
  assert.match(sql, /mcp_policy_guard_update/);
  assert.match(sql, /mcp_servers_endpoint_https_insert/);
  assert.match(sql, /MCP endpoint must use HTTPS without embedded credentials/);
});

test("MCP credentials are encrypted, owner-bound, and immutable in identity", async () => {
  const sql = await readFile(new URL("../migrations/0021_mcp_registry.sql", import.meta.url), "utf8");
  assert.match(sql, /ciphertext_b64 TEXT NOT NULL/);
  assert.match(sql, /iv_b64 TEXT NOT NULL CHECK\(length\(iv_b64\) = 16\)/);
  assert.match(sql, /mcp_server_credentials_owner_insert/);
  assert.match(sql, /mcp_server_credentials_identity_immutable/);
  assert.match(sql, /mcp_server_credentials_owner_update/);
  assert.match(sql, /MCP credential identity is immutable/);
});

test("MCP tool discovery records are disabled and immutable", async () => {
  const sql = await readFile(new URL("../migrations/0021_mcp_registry.sql", import.meta.url), "utf8");
  assert.match(sql, /input_schema_json TEXT NOT NULL CHECK\(json_valid\(input_schema_json\) AND json_type\(input_schema_json\) = 'object'\)/);
  assert.match(sql, /risk_level TEXT NOT NULL CHECK\(risk_level IN \('read','write','sensitive','external_execution','paid_ai'\)\)/);
  assert.match(sql, /mcp_tools_owner_insert/);
  assert.match(sql, /mcp_tools_immutable/);
  assert.match(sql, /MCP tool discovery metadata is immutable/);
});

test("MCP audit events preserve owner and server-tool relationship integrity", async () => {
  const sql = await readFile(new URL("../migrations/0021_mcp_registry.sql", import.meta.url), "utf8");
  assert.match(sql, /mcp_events_owner_insert/);
  assert.match(sql, /t\.server_id = NEW\.server_id/);
  assert.match(sql, /mcp_events_no_update/);
  assert.match(sql, /mcp_events_no_delete/);
  assert.match(sql, /MCP events are append-only/);
});


test("MCP registry service encrypts credentials and records metadata without contacting servers", async () => {
  const [service, api, vault] = await Promise.all([
    readFile(new URL("../src/operations/mcp-registry-service.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/api.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/integrations/credential-vault.ts", import.meta.url), "utf8")
  ]);
  assert.match(service, /isPrivateOrLocalHost/);
  assert.match(service, /endpoint\.protocol !== "https:"/);
  assert.match(service, /host === "localhost"/);
  assert.match(service, /fe\[89ab\]/);
  assert.match(service, /encryptMCPServerCredential/);
  assert.match(service, /encryptMCPServerCredential\(env, ownerId, serverId, credential\)/);
  assert.match(service, /mcp\.credential\.stored/);
  assert.match(service, /mcp\.server\.revoked/);
  assert.match(service, /DELETE FROM mcp_server_credentials WHERE owner_id = \? AND server_id = \?/);
  assert.match(service, /execution_allowed: false/);
  assert.doesNotMatch(service, /fetch\(/);
  assert.match(vault, /AES-256-GCM/);
  assert.match(vault, /mcp-server-credential/);
  assert.match(vault, /encryptMCPServerCredential/);
  assert.match(vault, /decryptMCPServerCredential/);
  assert.match(api, /path === "\/api\/mcp"/);
  assert.match(api, /"\/api\/mcp\/servers"/);
  assert.match(api, /mcpReviewMatch/);
  assert.match(api, /mcpToolPreviewMatch/);
  assert.match(api, /mcpCredentialMatch/);
  assert.match(api, /mcpToolsMatch/);
  assert.match(api, /execution_enabled: false/);
});

test("MCP registry never returns encrypted credential material or enables tool execution", async () => {
  const [service, sql] = await Promise.all([
    readFile(new URL("../src/operations/mcp-registry-service.ts", import.meta.url), "utf8"),
    readFile(new URL("../migrations/0021_mcp_registry.sql", import.meta.url), "utf8")
  ]);
  const readModel = service.slice(service.indexOf("export async function listMCPRegistry"), service.indexOf("export async function createMCPServer"));
  assert.doesNotMatch(readModel, /ciphertext_b64|iv_b64|credential_payload/i);
  assert.match(sql, /execution_enabled INTEGER NOT NULL DEFAULT 0 CHECK\(execution_enabled = 0\)/);
  assert.match(sql, /enabled INTEGER NOT NULL DEFAULT 0 CHECK\(enabled = 0\)/);
  assert.match(sql, /external_execution_enabled INTEGER NOT NULL DEFAULT 0 CHECK\(external_execution_enabled = 0\)/);
});
