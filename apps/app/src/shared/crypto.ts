// Password hashing and tokens with WebCrypto only (works in Workers and in Node for tests).

const enc = new TextEncoder();

/** Workers' WebCrypto refuses PBKDF2 above 100,000 iterations, so this is the most we can use there. */
export const PBKDF2_ITERATIONS = 100_000;
const SCHEME = "pbkdf2-sha256";

const b64 = (u8: Uint8Array) => btoa(String.fromCharCode(...u8));
function unb64(s: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}
const b64url = (u8: Uint8Array) => b64(u8).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

/** "pbkdf2-sha256$<iterations>$<salt b64>$<hash b64>" with a fresh 16-byte salt. */
export async function hashPassword(password: string, iterations = PBKDF2_ITERATIONS): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `${SCHEME}$${iterations}$${b64(salt)}$${b64(await derive(password, salt, iterations))}`;
}

/** Recomputes the hash with the stored salt and iterations and compares in constant time. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, iter, saltB64, hashB64, extra] = stored.split("$");
  const iterations = Number(iter);
  const salt = unb64(saltB64 ?? "");
  const expected = unb64(hashB64 ?? "");
  if (scheme !== SCHEME || extra !== undefined || !Number.isInteger(iterations) || iterations < 1 || iterations > PBKDF2_ITERATIONS || !salt || !expected || expected.length !== 32)
    return false;
  return timingSafeEqual(await derive(password, salt, iterations), expected);
}

/** A hash of a random password, checked against when the email is unknown so both paths take as long. */
let dummy: Promise<string> | null = null;
export const dummyHash = () => (dummy ??= hashPassword(b64url(crypto.getRandomValues(new Uint8Array(16)))));

/** Compares every byte regardless of where the first difference is. */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export const safeEqualString = (a: string, b: string) => timingSafeEqual(enc.encode(a), enc.encode(b));

/** URL-safe random token (32 bytes = 256 bits by default). */
export const randomToken = (bytes = 32) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
