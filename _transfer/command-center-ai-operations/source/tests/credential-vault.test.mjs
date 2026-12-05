import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

test("credential vault schema stores ciphertext only and enforces owner linkage", async () => {
  const sql = await readFile(new URL("../migrations/0005_provider_credential_vault.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS provider_credentials/);
  assert.match(sql, /ciphertext_b64 TEXT NOT NULL/);
  assert.match(sql, /iv_b64 TEXT NOT NULL/);
  assert.match(sql, /algorithm = 'AES-256-GCM'/);
  assert.match(sql, /provider_credentials_owner_insert/);
  assert.match(sql, /provider_credentials_owner_update/);
  assert.match(sql, /provider_connection_credential_ref_update/);
  assert.match(sql, /provider_credentials_clear_connection_ref/);
  assert.doesNotMatch(sql, /access_token TEXT|refresh_token TEXT|api_key TEXT|plaintext TEXT/i);
});

test("credential vault uses AES-256-GCM, random IVs, and owner-bound authenticated data", async () => {
  const vault = await readFile(new URL("../src/integrations/credential-vault.ts", import.meta.url), "utf8");
  assert.match(vault, /name: "AES-GCM"/);
  assert.match(vault, /crypto\.getRandomValues\(new Uint8Array\(12\)\)/);
  assert.match(vault, /additionalData: associatedData\(ownerId, connectionId, scope\)/);
  assert.match(vault, /"xuq-central-command-center"[\s\S]*scope[\s\S]*ownerId[\s\S]*connectionId/);
  assert.match(vault, /scope = "provider-credential"/);
  assert.match(vault, /tagLength: 128/);
  assert.match(vault, /MAX_CREDENTIAL_BYTES = 16_384/);
  assert.doesNotMatch(vault, /console\.(log|info|warn|error)/);
});

test("credential vault reads and writes are owner-scoped and never return credential payloads from API routes", async () => {
  const vault = await readFile(new URL("../src/integrations/credential-vault.ts", import.meta.url), "utf8");
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  assert.match(vault, /WHERE id = \? AND owner_id = \?/);
  assert.match(vault, /WHERE owner_id = \? AND connection_id = \?/);
  assert.match(vault, /provider\.credential\.store/);
  assert.match(vault, /provider\.credential\.delete/);
  assert.doesNotMatch(api, /ciphertext_b64/);
  assert.doesNotMatch(api, /return json\(\{[^\n]*PROVIDER_CREDENTIAL_ENCRYPTION_KEY/);
  assert.match(api, /return json\(\{ connection: \{ id: connectionId, provider_key: providerKey/);
  assert.doesNotMatch(api, /return json\(\{[^\n]*apiToken:/);
});

test("credential vault encryption key is a server-only optional Worker binding", async () => {
  const types = await readFile(new URL("../src/types.ts", import.meta.url), "utf8");
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(types, /PROVIDER_CREDENTIAL_ENCRYPTION_KEY\?: string/);
  assert.doesNotMatch(html + app, /PROVIDER_CREDENTIAL_ENCRYPTION_KEY/);
});


test("AES-GCM vault performs authenticated encryption and rejects tampering or owner substitution", async () => {
  const source = await readFile(new URL("../src/integrations/credential-vault.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const vault = await import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
  const makeKey = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  };
  const env = { PROVIDER_CREDENTIAL_ENCRYPTION_KEY: makeKey() };
  const ownerId = "owner-a";
  const connectionId = "connection-a";
  const payload = JSON.stringify({ access_token: "sample-secret-value", refresh_token: "sample-refresh-value" });
  const encrypted = await vault.encryptProviderCredential(env, ownerId, connectionId, payload);
  const record = { id: "credential-a", owner_id: ownerId, connection_id: connectionId, ...encrypted };
  assert.notEqual(encrypted.ciphertext_b64, payload);
  assert.equal(encrypted.iv_b64.length, 16);
  assert.equal(await vault.decryptProviderCredential(env, record), payload);

  const second = await vault.encryptProviderCredential(env, ownerId, connectionId, payload);
  assert.notEqual(second.iv_b64, encrypted.iv_b64);
  await assert.rejects(() => vault.decryptProviderCredential(env, { ...record, owner_id: "owner-b" }));
  await assert.rejects(() => vault.decryptProviderCredential(env, { ...record, connection_id: "connection-b" }));
  await assert.rejects(() => vault.decryptProviderCredential(env, { ...record, ciphertext_b64: (record.ciphertext_b64[0] === "A" ? "B" : "A") + record.ciphertext_b64.slice(1) }));
  await assert.rejects(() => vault.decryptProviderCredential({ PROVIDER_CREDENTIAL_ENCRYPTION_KEY: makeKey() }, record));
  await assert.rejects(() => vault.encryptProviderCredential({}, ownerId, connectionId, payload));
  await assert.rejects(() => vault.encryptProviderCredential(env, ownerId, connectionId, "x".repeat(16_385)));
});
