import { createHash, randomBytes } from "node:crypto";

/** Opaque session, CSRF and one-time handoff values have 256 bits of entropy.
 * Passwords use the separate salted scrypt verifier in identity/password. */
export function issueOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export function tokenDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
