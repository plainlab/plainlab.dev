// A stand-in for Google's sign-in, for local development and the smoke tests. It is used only when the
// request is to localhost AND FAKE_GOOGLE=1 (like RRA_TEST_TODAY), so a deployed app never offers it.
//
// It has the same three parts as the real thing:
//   - /auth/fake-google/authorize: a plain account-picker page (Sam Taylor, or any name and email)
//   - a token endpoint that checks the code, client, redirect URI and PKCE verifier and returns a signed ID token
//   - a JWKS document with the public half of an RSA key pair generated when the isolate starts
// The token and JWKS endpoints are answered in-process through the provider's `fetch`, so nothing
// listens on another port. Codes live in memory for 5 minutes and work once.

import { isLocal } from "../shared/local";
import { escapeHtml } from "../shared/mail";
import { pkceChallenge, type Jwk, type OidcProvider } from "./oidc";

export const FAKE_CLIENT_ID = "fake-google-client.apps.localhost";
export const FAKE_CLIENT_SECRET = "fake-google-secret";
export const FAKE_PATH = "/auth/fake-google";
const FAKE_KID = "fake-google-key-1";
const TOKEN_URL = "https://fake-google.invalid/token";
const JWKS_URL = "https://fake-google.invalid/jwks";

export const fakeIssuer = (origin: string) => `${origin}${FAKE_PATH}`;

export const SAM = { sub: "fake-sam-taylor", name: "Sam Taylor", email: "sam@example.co.uk" };

export const fakeGoogleOn = (env: { FAKE_GOOGLE?: string }, url: URL) => env.FAKE_GOOGLE === "1" && isLocal(url);

type KeyPair = { privateKey: CryptoKey; publicJwk: Jwk };
let keys: Promise<KeyPair> | null = null;

async function makeKeys(kid: string): Promise<KeyPair> {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  return { privateKey: pair.privateKey, publicJwk: { kty: "RSA", kid, alg: "RS256", use: "sig", n: jwk.n, e: jwk.e } };
}

/** This isolate's signing key (made on first use). */
export const fakeKeys = () => (keys ??= makeKeys(FAKE_KID));

/** A key pair that the JWKS doesn't publish, with the same kid: for "bad signature" tests. */
export const strangerKeys = () => makeKeys(FAKE_KID);

const b64url = (u8: Uint8Array) => btoa(String.fromCharCode(...u8)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64json = (v: unknown) => b64url(new TextEncoder().encode(JSON.stringify(v)));

/** Signs a JWT with RS256 (tests use this to forge tokens with wrong claims). */
export async function signJwt(claims: Record<string, unknown>, opts: { key?: KeyPair; header?: Record<string, unknown> } = {}): Promise<string> {
  const key = opts.key ?? (await fakeKeys());
  const head = b64json({ alg: "RS256", kid: key.publicJwk.kid, typ: "JWT", ...opts.header });
  const body = b64json(claims);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
}

interface PendingCode {
  redirectUri: string;
  challenge: string;
  nonce: string;
  sub: string;
  email: string;
  verified: boolean;
  name: string;
  issuer: string;
  expires: number;
}
const codes = new Map<string, PendingCode>();

/** The provider config the app uses on localhost. */
export function fakeProvider(origin: string, now: number = Date.now()): OidcProvider {
  return {
    id: "google",
    label: "Google (local test)",
    issuers: [fakeIssuer(origin)],
    authorizationEndpoint: `${origin}${FAKE_PATH}/authorize`,
    tokenEndpoint: TOKEN_URL,
    jwksUri: JWKS_URL,
    clientId: FAKE_CLIENT_ID,
    clientSecret: FAKE_CLIENT_SECRET,
    scopes: ["openid", "email", "profile"],
    fetch: ((input: RequestInfo | URL, init?: RequestInit) => fakeFetch(input, init, now)) as typeof fetch,
  };
}

async function fakeFetch(input: RequestInfo | URL, init: RequestInit | undefined, nowMs: number): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const out = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (url === JWKS_URL) return out(200, { keys: [(await fakeKeys()).publicJwk] });
  if (url !== TOKEN_URL || init?.method !== "POST") return out(404, { error: "not_found" });
  const form = new URLSearchParams(String(init.body ?? ""));
  if (form.get("grant_type") !== "authorization_code") return out(400, { error: "unsupported_grant_type" });
  if (form.get("client_id") !== FAKE_CLIENT_ID || form.get("client_secret") !== FAKE_CLIENT_SECRET) return out(401, { error: "invalid_client" });
  const code = form.get("code") ?? "";
  const pending = codes.get(code);
  codes.delete(code); // one use, right or wrong
  if (!pending || pending.expires < nowMs) return out(400, { error: "invalid_grant" });
  if (form.get("redirect_uri") !== pending.redirectUri) return out(400, { error: "redirect_uri_mismatch" });
  if ((await pkceChallenge(form.get("code_verifier") ?? "")) !== pending.challenge) return out(400, { error: "invalid_grant" });
  const now = Math.floor(nowMs / 1000);
  const id_token = await signJwt({
    iss: pending.issuer,
    aud: FAKE_CLIENT_ID,
    azp: FAKE_CLIENT_ID,
    sub: pending.sub,
    email: pending.email,
    email_verified: pending.verified,
    name: pending.name,
    nonce: pending.nonce,
    iat: now,
    exp: now + 3600,
  });
  return out(200, { access_token: "fake-access-token", token_type: "Bearer", expires_in: 3600, id_token, scope: "openid email profile" });
}

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-robots-tag": "noindex",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

const KEEP = ["client_id", "redirect_uri", "state", "nonce", "code_challenge", "code_challenge_method", "scope", "response_type"] as const;

function badRequest(msg: string) {
  return new Response(`<!doctype html><title>Fake Google</title><p>${escapeHtml(msg)}</p>`, { status: 400, headers: PAGE_HEADERS });
}

/** Checks the authorization request the way Google would, before showing the picker or issuing a code. */
function checkRequest(p: URLSearchParams, origin: string): string | null {
  if (p.get("client_id") !== FAKE_CLIENT_ID) return "Unknown client_id.";
  if (p.get("response_type") !== "code") return "response_type must be code.";
  if (p.get("redirect_uri") !== `${origin}/auth/google/callback`) return "redirect_uri is not registered for this client.";
  if (p.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(p.get("code_challenge") ?? "")) return "A PKCE S256 code_challenge is required.";
  if (!p.get("state") || !p.get("nonce")) return "state and nonce are required.";
  const scopes = (p.get("scope") ?? "").split(" ");
  if (!scopes.includes("openid")) return "scope must include openid.";
  return null;
}

function picker(p: URLSearchParams): Response {
  const hidden = KEEP.map((k) => `<input type="hidden" name="${k}" value="${escapeHtml(p.get(k) ?? "")}">`).join("");
  const html = `<!doctype html>
<html lang="en-GB">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Choose an account (fake Google)</title><link rel="stylesheet" href="/assets/plainlab-ui.css"><link rel="stylesheet" href="/assets/launcher.css"></head>
<body>
<main class="wrap narrow fake-google">
<h1>Choose an account</h1>
<p>This is the local stand-in for Google sign-in. It only runs on localhost.</p>
<form method="post">${hidden}<input type="hidden" name="account" value="sam">
<button class="btn btn-line" type="submit">Sam Taylor, ${escapeHtml(SAM.email)}</button>
</form>
<h2>Use another account</h2>
<form method="post">${hidden}<input type="hidden" name="account" value="custom">
<div class="field"><label for="name">Name</label><input id="name" name="name" type="text" autocomplete="off" maxlength="100"></div>
<div class="field"><label for="email">Email</label><input id="email" name="email" type="email" required autocomplete="off" maxlength="254"></div>
<label class="check"><input type="checkbox" name="verified" value="1" checked><span>Google says this email is verified</span></label>
<button class="btn" type="submit">Continue</button>
</form>
<form method="post">${hidden}<input type="hidden" name="account" value="cancel"><button class="btn btn-quiet" type="submit">Cancel</button></form>
</main>
</body>
</html>`;
  return new Response(html, { status: 200, headers: PAGE_HEADERS });
}

async function subFor(email: string) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email)));
  return "fake-" + [...d.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Handles /auth/fake-google/authorize (GET shows the picker, POST issues a code). Returns null for other paths. */
export async function fakeGoogleRoute(request: Request, url: URL, now: number = Date.now()): Promise<Response | null> {
  if (url.pathname !== `${FAKE_PATH}/authorize`) return null;
  if (request.method === "GET") {
    const problem = checkRequest(url.searchParams, url.origin);
    return problem ? badRequest(problem) : picker(url.searchParams);
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "GET, POST" } });
  const form = new URLSearchParams(await request.text());
  const problem = checkRequest(form, url.origin);
  if (problem) return badRequest(problem);
  const back = new URL(form.get("redirect_uri")!);
  back.searchParams.set("state", form.get("state")!);
  const account = form.get("account");
  if (account === "cancel") {
    back.searchParams.set("error", "access_denied");
    return new Response(null, { status: 303, headers: { location: back.toString(), "cache-control": "no-store" } });
  }
  let who: { sub: string; name: string; email: string; verified: boolean };
  if (account === "custom") {
    const email = (form.get("email") ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return badRequest("Enter an email address.");
    who = { sub: await subFor(email), name: (form.get("name") ?? "").trim().slice(0, 100) || email, email, verified: form.get("verified") === "1" };
  } else {
    who = { ...SAM, verified: true };
  }
  const code = crypto.randomUUID();
  codes.set(code, {
    redirectUri: form.get("redirect_uri")!,
    challenge: form.get("code_challenge")!,
    nonce: form.get("nonce")!,
    issuer: fakeIssuer(url.origin),
    expires: now + 5 * 60 * 1000,
    ...who,
  });
  back.searchParams.set("code", code);
  return new Response(null, { status: 303, headers: { location: back.toString(), "cache-control": "no-store" } });
}
