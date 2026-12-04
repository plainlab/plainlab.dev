// A small OpenID Connect client for "Continue with Google" (authorization code flow with state,
// PKCE S256 and nonce), written against WebCrypto so it runs in Workers and in Node tests.
//
// Google's steps for validating an ID token are followed here:
// https://developers.google.com/identity/openid-connect/openid-connect#validatinganidtoken
// (signature against Google's published keys, iss, aud, exp, plus our own nonce and iat checks).
//
// Providers are plain config objects (OidcProvider), so another one can be added without touching
// the flow. Microsoft would need a per-tenant issuer check (issuerOk) and its own claims mapping;
// it isn't built yet.

const enc = new TextEncoder();
const b64url = (u8: Uint8Array) => btoa(String.fromCharCode(...u8)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function b64urlBytes(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
    return Uint8Array.from(atob(pad), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export interface Jwk {
  kty: string;
  kid?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
}

export interface OidcProvider {
  /** Stored in identities.provider. */
  id: "google" | "microsoft";
  label: string;
  /** Accepted `iss` values. */
  issuers: string[];
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  clientId: string;
  clientSecret: string;
  scopes: string[];
  /** Makes the token and JWKS requests (the fake provider answers them in-process). */
  fetch: typeof fetch;
  /** Extra query parameters on the authorization URL. */
  extraAuthParams?: Record<string, string>;
}

/** What a provider tells us about the person, after every check has passed. */
export interface VerifiedIdentity {
  provider: OidcProvider["id"];
  subject: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
}

/** Reasons a sign-in is refused; each is a stable code shown as a short message by the launcher. */
export class OidcError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

/** A PKCE pair: a 43-character verifier and its S256 challenge (RFC 7636 section 4). */
export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  return { verifier, challenge: await pkceChallenge(verifier) };
}

export const pkceChallenge = async (verifier: string) => b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(verifier))));

export function authorizationUrl(p: OidcProvider, a: { redirectUri: string; state: string; nonce: string; codeChallenge: string }): string {
  const u = new URL(p.authorizationEndpoint);
  const params: Record<string, string> = {
    response_type: "code",
    client_id: p.clientId,
    redirect_uri: a.redirectUri,
    scope: p.scopes.join(" "),
    state: a.state,
    nonce: a.nonce,
    code_challenge: a.codeChallenge,
    code_challenge_method: "S256",
    ...p.extraAuthParams,
  };
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

/** Swaps the authorization code for tokens (client secret in the body) and returns the ID token. */
export async function exchangeCode(p: OidcProvider, a: { code: string; redirectUri: string; codeVerifier: string }): Promise<string> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: a.code,
    redirect_uri: a.redirectUri,
    client_id: p.clientId,
    client_secret: p.clientSecret,
    code_verifier: a.codeVerifier,
  });
  let res: Response;
  try {
    res = await p.fetch(p.tokenEndpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body });
  } catch {
    throw new OidcError("token_exchange");
  }
  const data = (await res.json().catch(() => ({}))) as { id_token?: unknown; error?: unknown };
  if (!res.ok || typeof data.id_token !== "string") {
    console.warn("oidc token exchange refused", { provider: p.id, status: res.status, error: String(data.error ?? "").slice(0, 60) });
    throw new OidcError("token_exchange");
  }
  return data.id_token;
}

// Keys are cached per isolate for an hour, and fetched again once when a token names a key we don't have
// (Google rotates its keys).
const JWKS_TTL_MS = 3600 * 1000;
const jwksCache = new Map<string, { at: number; keys: Jwk[] }>();

async function fetchJwks(p: OidcProvider, now: number, force: boolean): Promise<Jwk[]> {
  const hit = jwksCache.get(p.jwksUri);
  if (hit && !force && now - hit.at < JWKS_TTL_MS) return hit.keys;
  let keys: Jwk[] = [];
  try {
    const res = await p.fetch(p.jwksUri, { headers: { accept: "application/json" } });
    const data = (await res.json()) as { keys?: unknown };
    if (res.ok && Array.isArray(data.keys)) keys = data.keys as Jwk[];
  } catch {
    // treated as "no keys" below
  }
  if (!keys.length) throw new OidcError("jwks");
  jwksCache.set(p.jwksUri, { at: now, keys });
  return keys;
}

/** For tests: forget cached keys. */
export const clearJwksCache = () => jwksCache.clear();

async function findKey(p: OidcProvider, kid: string, now: number): Promise<Jwk> {
  let key = (await fetchJwks(p, now, false)).find((k) => k.kid === kid);
  if (!key) key = (await fetchJwks(p, now, true)).find((k) => k.kid === kid);
  if (!key || key.kty !== "RSA" || (key.alg && key.alg !== "RS256") || (key.use && key.use !== "sig")) throw new OidcError("bad_signature");
  return key;
}

/** Allowed clock difference for exp and iat. */
const SKEW_S = 60;
/** ID tokens issued longer ago than this are refused even if not yet expired. */
const MAX_AGE_S = 10 * 60;

/**
 * Checks an ID token and returns its claims: RS256 signature against the provider's keys, `iss`, `aud`
 * (and `azp` when present), `exp`, `iat`, our `nonce`, and a `sub`.
 */
export async function verifyIdToken(p: OidcProvider, idToken: string, expected: { nonce: string; now: number }): Promise<Record<string, unknown>> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new OidcError("bad_token");
  const [h, c, s] = parts.map(b64urlBytes);
  if (!h || !c || !s) throw new OidcError("bad_token");
  let header: { alg?: unknown; kid?: unknown };
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(new TextDecoder().decode(h));
    claims = JSON.parse(new TextDecoder().decode(c));
  } catch {
    throw new OidcError("bad_token");
  }
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) throw new OidcError("bad_token");
  // Only RS256: never "none", and never an HMAC algorithm that would treat the public key as a secret.
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new OidcError("bad_signature");
  const jwk = await findKey(p, header.kid, expected.now);
  let valid = false;
  try {
    const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, s, enc.encode(`${parts[0]}.${parts[1]}`));
  } catch {
    valid = false;
  }
  if (!valid) throw new OidcError("bad_signature");

  if (typeof claims.iss !== "string" || !p.issuers.includes(claims.iss)) throw new OidcError("bad_issuer");
  const aud = claims.aud;
  const audOk = typeof aud === "string" ? aud === p.clientId : Array.isArray(aud) && aud.includes(p.clientId);
  if (!audOk || (claims.azp !== undefined && claims.azp !== p.clientId)) throw new OidcError("bad_audience");
  const nowS = Math.floor(expected.now / 1000);
  if (typeof claims.exp !== "number" || claims.exp + SKEW_S < nowS) throw new OidcError("expired");
  if (typeof claims.iat !== "number" || claims.iat - SKEW_S > nowS || nowS - claims.iat > MAX_AGE_S) throw new OidcError("expired");
  if (typeof claims.nonce !== "string" || claims.nonce !== expected.nonce) throw new OidcError("bad_nonce");
  if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 255) throw new OidcError("bad_token");
  return claims;
}

/**
 * Google's claims as an identity. Only a verified email is accepted, because accounts are linked by
 * email: an unverified address could belong to someone else.
 */
export function googleIdentity(claims: Record<string, unknown>): VerifiedIdentity {
  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  if (!email || email.length > 254) throw new OidcError("no_email");
  if (claims.email_verified !== true && claims.email_verified !== "true") throw new OidcError("email_unverified");
  const name = typeof claims.name === "string" ? claims.name.replace(/\s+/g, " ").trim().slice(0, 150) || null : null;
  return { provider: "google", subject: claims.sub as string, email, emailVerified: true, name };
}
