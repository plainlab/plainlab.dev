// The PlainLab account: sign-in (Google, or a code sent by email), the session and the launcher's data.
// Mounted by functions/auth/[[path]].ts (browser redirects) and functions/api/[[path]].ts (JSON).
//
//   GET  /auth/google/start?next=/rra/   starts "Continue with Google" (a plain link, so no form post)
//   GET  /auth/google/callback          Google sends the browser back here
//   GET|POST /auth/fake-google/authorize  local stand-in for Google (localhost + FAKE_GOOGLE=1 only)
//   GET  /api/me                        who is signed in, plus the CSRF token
//   GET  /api/apps                      each app's status for the launcher
//   POST /api/auth/email/start          { email }: sends a six-digit code
//   POST /api/auth/email/verify         { email, code }: signs in
//   POST /api/auth/signout              { everywhere?: true }: ends this session (or all of them)

import { randomToken, safeEqualString, sha256Hex } from "../shared/crypto";
import { API_HEADERS, fail, getCookie, HttpError, json, readJson, sameOrigin, setCookie, UNSAFE_METHODS } from "../shared/http";
import { appOrigin, isLocal } from "../shared/local";
import { dailyLimit, mailerFromEnv, type MailEnv, type Mailer } from "../shared/mail";
import { normEmail, startEmailCode, validEmail, verifyEmailCode } from "./email-code";
import { fakeGoogleOn, fakeGoogleRoute, fakeProvider } from "./fake-google";
import { LinkError, linkIdentity } from "./link";
import { authorizationUrl, exchangeCode, googleIdentity, OidcError, pkcePair, verifyIdToken, type OidcProvider } from "./oidc";
import { createSession, csrfOk, endIncomingSession, readSession, sessionCookie, signOut, type AccountSession } from "./session";
import { rraStatus, type Env as RraEnv } from "../rra/api";
import { shortLetsStatus, type Env as ShortLetsEnv } from "../short-lets/api";
import { cbamStatus, type Env as CbamEnv } from "../cbam/api";

export interface Env extends MailEnv, RraEnv, ShortLetsEnv, CbamEnv {
  ACCOUNTS_DB: D1Database;
  /** From the Google Cloud OAuth client (a Cloudflare secret). Without both, Google sign-in is off. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** "1" turns on the fake Google provider, honoured only on localhost. */
  FAKE_GOOGLE?: string;
}

export interface Options {
  mailer?: Mailer;
  /** Replaces the Google provider (tests). */
  google?: OidcProvider | null;
}

export const FLOW_COOKIE = "__Host-plainlab_oidc";
const FLOW_TTL_MS = 10 * 60 * 1000;

export const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

/**
 * Google's endpoints, from https://accounts.google.com/.well-known/openid-configuration. On localhost
 * with FAKE_GOOGLE=1 the fake provider is used instead; with no client ID and secret, null.
 */
export function googleProvider(env: Env, url: URL, now: number): OidcProvider | null {
  if (fakeGoogleOn(env, url)) return fakeProvider(url.origin, now);
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    id: "google",
    label: "Google",
    issuers: GOOGLE_ISSUERS,
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    jwksUri: "https://www.googleapis.com/oauth2/v3/certs",
    clientId,
    clientSecret,
    scopes: ["openid", "email", "profile"],
    fetch: (...a) => fetch(...a),
    extraAuthParams: { prompt: "select_account" },
  };
}

/**
 * Where to go after signing in: a path on this site under the launcher or one of the apps, or "/".
 * Anything else (another site, "//host", backslashes, odd characters) becomes "/".
 */
export function safeNext(v: unknown): string {
  if (typeof v !== "string" || v.length > 300) return "/";
  if (!/^\/(?:(?:rra|short-lets|cbam)(?:\/[A-Za-z0-9/_.~=&?%#-]*)?)?(?:\?[A-Za-z0-9_.~=&%-]*)?$/.test(v)) return "/";
  if (v.includes("//") || v.includes("/..") || v.includes("\\")) return "/";
  return v;
}

const redirect = (location: string, cookies: string[] = []) => {
  const headers = new Headers({ location, ...API_HEADERS });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 302, headers });
};

const notAllowed = (allow: string) => fail(405, "method_not_allowed", {}, { allow });

export async function handleAccounts(request: Request, env: Env, now = Date.now(), opts: Options = {}): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();
  const google = opts.google !== undefined ? opts.google : googleProvider(env, url, now);
  try {
    if (path.startsWith("/auth/fake-google/")) {
      const res = fakeGoogleOn(env, url) ? await fakeGoogleRoute(request, url, now) : null;
      return res ?? fail(404, "not_found");
    }
    if (path === "/auth/google/start") return method === "GET" ? await googleStart(env, url, now, google) : notAllowed("GET");
    if (path === "/auth/google/callback") return method === "GET" ? await googleCallback(request, env, url, now, google) : notAllowed("GET");
    if (!path.startsWith("/api/")) return fail(404, "not_found");

    if (UNSAFE_METHODS.has(method) && !sameOrigin(request, env.ALLOWED_ORIGINS)) return fail(403, "origin");
    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
    const db = env.ACCOUNTS_DB;

    if (path === "/api/auth/email/start") {
      if (method !== "POST") return notAllowed("POST");
      const email = normEmail((await readJson(request)).email);
      if (!validEmail(email)) return fail(400, "invalid", { errors: { email: "Enter an email address, like name@example.co.uk." } });
      const r = await startEmailCode(db, opts.mailer ?? mailerFromEnv(env, isLocal(url)), email, ip, now, { limit: dailyLimit(env, "signin") });
      if (r.ok) return json(200, { ok: true, message: `We've sent a six-digit code to ${email}. It works for 10 minutes.` });
      const orGoogle = google ? " Use “Continue with Google” instead," : "";
      if (r.reason === "mail_capped")
        return fail(503, "mail_capped", { message: `We've sent as many sign-in emails as we can today, so we can't send a code now.${orGoogle ? orGoogle + " or try" : " Try"} again tomorrow.`, google: !!google });
      if (r.reason === "mail_failed") return fail(503, "mail_failed", { message: `We couldn't send the email just now.${orGoogle ? orGoogle + " or try" : " Try"} again in a few minutes.`, google: !!google });
      if (r.reason === "email_limit")
        return fail(429, "email_limit", { message: "Too many codes have been sent to this address. Use the latest code you were sent, or wait an hour and ask again." }, { "retry-after": "3600" });
      return fail(429, "rate_limited", { message: "Too many codes asked for. Use the latest code you were sent, or wait 15 minutes and ask again." }, { "retry-after": "900" });
    }
    if (path === "/api/auth/email/verify") {
      if (method !== "POST") return notAllowed("POST");
      const body = await readJson(request);
      const email = normEmail(body.email);
      const code = typeof body.code === "string" ? body.code.replace(/\s+/g, "") : "";
      if (!validEmail(email)) return fail(400, "invalid", { errors: { email: "Enter an email address, like name@example.co.uk." } });
      if (!/^\d{6}$/.test(code)) return fail(400, "invalid", { errors: { code: "Enter the six-digit code from the email." } });
      const r = await verifyEmailCode(db, email, code, ip, now);
      if (!r.ok && r.reason === "rate_limited") return fail(429, "rate_limited", { message: "Too many wrong codes. Wait 15 minutes, then ask for a new code." }, { "retry-after": "900" });
      if (!r.ok) return fail(400, "code_invalid", { errors: { code: "That code is wrong or has expired. Check the latest email, or ask for a new code." } });
      const userId = await linkIdentity(db, { provider: "email", subject: email, email, emailVerified: true, name: null }, now);
      await endIncomingSession(db, request);
      const { token, csrf } = await createSession(db, userId, now);
      return json(200, { ok: true, csrf, next: safeNext(body.next) }, { "set-cookie": sessionCookie(token) });
    }

    const session = await readSession(db, request, now);
    if (path === "/api/me") {
      if (method !== "GET") return notAllowed("GET");
      if (!session) return json(200, { ok: true, signed_in: false, google: !!google });
      return json(200, { ok: true, signed_in: true, ...me(session), methods: await methods(db, session.userId) });
    }
    if (!session) return fail(401, "signed_out");
    if (UNSAFE_METHODS.has(method) && !csrfOk(request, session)) return fail(403, "csrf");
    if (path === "/api/auth/signout") {
      if (method !== "POST") return notAllowed("POST");
      const body = request.headers.get("content-type") ? await readJson(request) : {};
      return signOut(db, session, body.everywhere === true);
    }
    if (path === "/api/apps") return method === "GET" ? json(200, { ok: true, apps: await appStatuses(env, session.userId, url, now) }) : notAllowed("GET");
    return fail(404, "not_found");
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.code, e.details ?? {});
    console.error("accounts error", e);
    return fail(500, "server_error");
  }
}

const me = (s: AccountSession) => ({ csrf: s.csrf, user: { email: s.email, name: s.name } });

async function methods(db: D1Database, userId: number): Promise<string[]> {
  const { results } = await db.prepare("SELECT DISTINCT provider FROM identities WHERE user_id = ? ORDER BY provider").bind(userId).all<{ provider: string }>();
  return results.map((r) => r.provider);
}

export async function appStatuses(env: Env, userId: number, url: URL, now: number) {
  return Promise.all([rraStatus(env, userId, url, now), shortLetsStatus(env, userId, url, now), cbamStatus(env, userId, url, now)]);
}

const callbackUrl = (env: Env, url: URL) => `${appOrigin(env.APP_URL, url)}/auth/google/callback`;
const flowCookie = (value: string, maxAge: number) => setCookie(FLOW_COOKIE, value, maxAge);

async function googleStart(env: Env, url: URL, now: number, google: OidcProvider | null): Promise<Response> {
  const next = safeNext(url.searchParams.get("next"));
  if (!google) return redirect(`/?error=google_off`);
  const state = randomToken();
  const nonce = randomToken();
  const browser = randomToken();
  const { verifier, challenge } = await pkcePair();
  const db = env.ACCOUNTS_DB;
  await db.batch([
    db.prepare("DELETE FROM oidc_flows WHERE expires_at < ?").bind(now),
    db
      .prepare("INSERT INTO oidc_flows (state_hash, browser_hash, provider, code_verifier, nonce, next, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(await sha256Hex(state), await sha256Hex(browser), google.id, verifier, nonce, next, now + FLOW_TTL_MS),
  ]);
  const location = authorizationUrl(google, { redirectUri: callbackUrl(env, url), state, nonce, codeChallenge: challenge });
  return redirect(location, [flowCookie(browser, FLOW_TTL_MS / 1000)]);
}

async function googleCallback(request: Request, env: Env, url: URL, now: number, google: OidcProvider | null): Promise<Response> {
  const clear = flowCookie("", 0);
  const failTo = (code: string, next = "/") => redirect(`/?error=${encodeURIComponent(code)}${next !== "/" ? `&next=${encodeURIComponent(next)}` : ""}`, [clear]);
  const state = url.searchParams.get("state") ?? "";
  const browser = getCookie(request, FLOW_COOKIE) ?? "";
  if (!state || state.length > 100 || !browser) return failTo("state");
  const db = env.ACCOUNTS_DB;
  // Used once: the row is deleted as it is read, whatever happens next.
  const flow = await db
    .prepare("DELETE FROM oidc_flows WHERE state_hash = ? RETURNING browser_hash, provider, code_verifier, nonce, next, expires_at")
    .bind(await sha256Hex(state))
    .first<{ browser_hash: string; provider: string; code_verifier: string; nonce: string; next: string; expires_at: number }>();
  if (!flow || flow.expires_at < now || !safeEqualString(await sha256Hex(browser), flow.browser_hash)) return failTo("state");
  if (url.searchParams.get("error")) return failTo("google_cancelled", flow.next);
  if (!google || google.id !== flow.provider) return failTo("google_off", flow.next);
  const code = url.searchParams.get("code") ?? "";
  if (!code || code.length > 2048) return failTo("state", flow.next);
  try {
    const idToken = await exchangeCode(google, { code, redirectUri: callbackUrl(env, url), codeVerifier: flow.code_verifier });
    const identity = googleIdentity(await verifyIdToken(google, idToken, { nonce: flow.nonce, now }));
    const userId = await linkIdentity(db, identity, now);
    await endIncomingSession(db, request);
    const { token } = await createSession(db, userId, now);
    return redirect(safeNext(flow.next), [clear, sessionCookie(token)]);
  } catch (e) {
    if (e instanceof OidcError || e instanceof LinkError) {
      console.warn("google sign-in refused", { code: e.code });
      return failTo(e.code, flow.next);
    }
    throw e;
  }
}
