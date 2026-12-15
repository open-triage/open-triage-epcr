import { randomBytes, scrypt as nodeScrypt, timingSafeEqual } from "node:crypto";
const keyLength = 64;
const saltLength = 16;
export const MAX_PASSWORD_LENGTH = 1024;
const parameters = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;
const verifierPrefix = `scrypt$${parameters.N}$${parameters.r}$${parameters.p}$`;

function scrypt(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => nodeScrypt(password, salt, keyLength, parameters, (error, derived) => {
    if (error) reject(error); else resolve(derived);
  }));
}

export function validatePassword(password: string): void {
  if (password.length < 12 || password.length > MAX_PASSWORD_LENGTH) {
    throw new Error("Passwords must contain between 12 and 1024 characters");
  }
}

export async function createPasswordVerifier(password: string): Promise<string> {
  validatePassword(password);
  const salt = randomBytes(saltLength);
  const derived = await scrypt(password, salt);
  return `${verifierPrefix}${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

export async function verifyPassword(password: string, verifier: string): Promise<boolean> {
  // Only accept the profile issued above. Never take the work factor or the
  // comparison length from a corrupt credential. Node tolerates invalid base64.
  if (password.length > MAX_PASSWORD_LENGTH || !verifier.startsWith(verifierPrefix)) return false;
  const [encodedSalt, encodedDerived, extra] = verifier.slice(verifierPrefix.length).split("$", 3);
  if (!encodedSalt || !encodedDerived || extra !== undefined) return false;
  const salt = Buffer.from(encodedSalt, "base64url");
  const expected = Buffer.from(encodedDerived, "base64url");
  if (salt.length !== saltLength || expected.length !== keyLength ||
      salt.toString("base64url") !== encodedSalt || expected.toString("base64url") !== encodedDerived) return false;
  try {
    return timingSafeEqual(await scrypt(password, salt), expected);
  } catch {
    return false;
  }
}
