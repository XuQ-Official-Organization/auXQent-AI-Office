export interface ProviderCredentialVaultEnv {
  PROVIDER_CREDENTIAL_ENCRYPTION_KEY?: string;
}

export interface EncryptedProviderCredential {
  ciphertext: string;
  iv: string;
  keyVersion: 1;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function decodeBase64(value: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("PROVIDER_VAULT_KEY_INVALID");
  }
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function encodeBase64(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function importVaultKey(env: ProviderCredentialVaultEnv): Promise<CryptoKey> {
  const encoded = env.PROVIDER_CREDENTIAL_ENCRYPTION_KEY;
  if (!encoded) throw new Error("PROVIDER_VAULT_UNAVAILABLE");
  const raw = decodeBase64(encoded);
  if (raw.byteLength !== 32) throw new Error("PROVIDER_VAULT_KEY_INVALID");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

function additionalData(organizationId: string, providerId: string, credentialKind: string): Uint8Array {
  if (!organizationId || !providerId || !credentialKind) throw new Error("PROVIDER_VAULT_CONTEXT_INVALID");
  return encoder.encode(["xuq-ai-provider-credential-v1", organizationId, providerId, credentialKind].join(":"));
}

export async function encryptProviderCredential(
  env: ProviderCredentialVaultEnv,
  context: { organizationId: string; providerId: string; credentialKind: string },
  secret: string,
): Promise<EncryptedProviderCredential> {
  if (typeof secret !== "string" || secret.length < 1 || secret.length > 16_384) {
    throw new Error("PROVIDER_CREDENTIAL_INVALID");
  }
  const key = await importVaultKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: additionalData(context.organizationId, context.providerId, context.credentialKind), tagLength: 128 },
    key,
    encoder.encode(secret),
  );
  return { ciphertext: encodeBase64(new Uint8Array(encrypted)), iv: encodeBase64(iv), keyVersion: 1 };
}

export async function decryptProviderCredential(
  env: ProviderCredentialVaultEnv,
  context: { organizationId: string; providerId: string; credentialKind: string },
  stored: EncryptedProviderCredential,
): Promise<string> {
  if (stored.keyVersion !== 1) throw new Error("PROVIDER_VAULT_KEY_VERSION_UNSUPPORTED");
  const key = await importVaultKey(env);
  const iv = decodeBase64(stored.iv);
  const ciphertext = decodeBase64(stored.ciphertext);
  if (iv.byteLength !== 12 || ciphertext.byteLength < 17) throw new Error("PROVIDER_CREDENTIAL_INVALID");
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: additionalData(context.organizationId, context.providerId, context.credentialKind), tagLength: 128 },
      key,
      ciphertext,
    );
    return decoder.decode(plaintext);
  } catch {
    throw new Error("PROVIDER_CREDENTIAL_DECRYPT_FAILED");
  }
}
