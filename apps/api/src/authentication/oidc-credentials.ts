import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const nonceBytes = 12;
const authTagLength = 16;

function key(version: string): Buffer {
  let keys: unknown;
  try { keys = JSON.parse(process.env.OIDC_CREDENTIAL_KEYS_JSON || "{}"); } catch { throw new Error("OIDC credential encryption is unavailable"); }
  const value = keys && typeof keys === "object" ? (keys as Record<string, unknown>)[version] : undefined;
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(value)) throw new Error("OIDC credential encryption is unavailable");
  const result = Buffer.from(value, "base64");
  if (result.length !== 32) throw new Error("OIDC credential encryption is unavailable");
  return result;
}
export function encryptCredential(secret: string, groupId: string, providerId: string) {
  const version = process.env.OIDC_CREDENTIAL_KEY_VERSION || "1";
  return encryptWithKey(secret,groupId,providerId,version,key(version));
}
export type CredentialEnvelope = {version:string;nonce:string;ciphertext:string;tag:string;keyScope?:"agency"};
export function encryptWithKey(secret:string,groupId:string,providerId:string,version:string,keyBytes:Buffer):CredentialEnvelope {
  const nonce = randomBytes(nonceBytes);
  const cipher = createCipheriv("aes-256-gcm", keyBytes, nonce, { authTagLength });
  cipher.setAAD(Buffer.from(`oidc-client-secret:${groupId}:${providerId}:${version}`));
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return { version, nonce: nonce.toString("base64"), ciphertext: ciphertext.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}
export function decryptCredential(envelope: ReturnType<typeof encryptCredential>, groupId: string, providerId: string): string {
  return decryptWithKey(envelope,groupId,providerId,key(envelope.version));
}
export function decryptWithKey(envelope:CredentialEnvelope,groupId:string,providerId:string,keyBytes:Buffer):string {
  const nonce = Buffer.from(envelope.nonce, "base64");
  const tag = Buffer.from(envelope.tag, "base64");
  const ciphertext = Buffer.from(envelope.ciphertext, "base64");
  // Node's Base64 decoder ignores invalid characters and GCM can accept short
  // tags. Require the exact envelope format issued for every credential type.
  if (nonce.length !== nonceBytes || nonce.toString("base64") !== envelope.nonce ||
      tag.length !== authTagLength || tag.toString("base64") !== envelope.tag ||
      ciphertext.toString("base64") !== envelope.ciphertext) {
    throw new Error("OIDC credential encryption is unavailable");
  }
  const decipher = createDecipheriv("aes-256-gcm", keyBytes, nonce, { authTagLength });
  decipher.setAAD(Buffer.from(`oidc-client-secret:${groupId}:${providerId}:${envelope.version}`));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
