import { describe, expect, it } from "vitest";
import { decryptProviderCredential, encryptProviderCredential } from "../src/provider-vault";

const key = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, index) => index + 1)));
const env = { PROVIDER_CREDENTIAL_ENCRYPTION_KEY: key };
const context = { organizationId: "org-1", providerId: "provider-1", credentialKind: "api_key" };

describe("provider credential vault", () => {
  it("encrypts credentials and decrypts only with the matching tenant/provider context", async () => {
    const encrypted = await encryptProviderCredential(env, context, "test-secret-value");
    expect(encrypted.ciphertext).not.toContain("test-secret-value");
    expect(await decryptProviderCredential(env, context, encrypted)).toBe("test-secret-value");
    await expect(decryptProviderCredential(env, { ...context, organizationId: "org-2" }, encrypted)).rejects.toThrow("PROVIDER_CREDENTIAL_DECRYPT_FAILED");
    await expect(decryptProviderCredential(env, { ...context, providerId: "provider-2" }, encrypted)).rejects.toThrow("PROVIDER_CREDENTIAL_DECRYPT_FAILED");
  });

  it("uses a fresh IV for every encryption", async () => {
    const first = await encryptProviderCredential(env, context, "same-secret");
    const second = await encryptProviderCredential(env, context, "same-secret");
    expect(first.iv).not.toBe(second.iv);
    expect(first.ciphertext).not.toBe(second.ciphertext);
  });

  it("fails closed when the encryption key is missing or malformed", async () => {
    await expect(encryptProviderCredential({}, context, "secret")).rejects.toThrow("PROVIDER_VAULT_UNAVAILABLE");
    await expect(encryptProviderCredential({ PROVIDER_CREDENTIAL_ENCRYPTION_KEY: btoa("short") }, context, "secret")).rejects.toThrow("PROVIDER_VAULT_KEY_INVALID");
  });

  it("rejects empty and oversized credentials", async () => {
    await expect(encryptProviderCredential(env, context, "")).rejects.toThrow("PROVIDER_CREDENTIAL_INVALID");
    await expect(encryptProviderCredential(env, context, "x".repeat(16_385))).rejects.toThrow("PROVIDER_CREDENTIAL_INVALID");
  });

  it("rejects unsupported key versions and tampered ciphertext", async () => {
    const encrypted = await encryptProviderCredential(env, context, "secret");
    await expect(decryptProviderCredential(env, context, { ...encrypted, keyVersion: 2 })).rejects.toThrow("PROVIDER_VAULT_KEY_VERSION_UNSUPPORTED");
    await expect(decryptProviderCredential(env, context, { ...encrypted, ciphertext: btoa("tampered-data") })).rejects.toThrow();
  });
});
