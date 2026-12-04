// The shared PlainLab account: Google sign-in (OIDC code flow with state, PKCE and nonce, and the ID
// token checks), the email one-time code with its lockout, linking by verified email, one session for
// the launcher and all three apps, sign-out everywhere, CSRF, and where "next" may send the browser.
// No network: Google is either the in-process fake provider (localhost + FAKE_GOOGLE=1) or a test
// provider whose token endpoint returns a token forged by the test.
import { beforeEach, describe, expect, it } from "vitest";
import { handleAccounts, safeNext, type Env } from "../src/accounts/api";
import { FAKE_CLIENT_ID, fakeIssuer, fakeKeys, SAM, signJwt, strangerKeys } from "../src/accounts/fake-google";
import { clearJwksCache, type OidcProvider } from "../src/accounts/oidc";
import { handleApi as rraApi } from "../src/rra/api";
import { handleApi as shortLetsApi } from "../src/short-lets/api";
import { handleApi as cbamApi } from "../src/cbam/api";
import { CODE_EMAIL_DAILY_LIMIT, CODE_EMAIL_LIMIT, CODE_IP_DAILY_LIMIT, CODE_IP_LIMIT, CODE_PAIR_LIMIT, EMAIL_FAILURE_LIMIT, IP_FAILURE_LIMIT, PAIR_FAILURE_LIMIT } from "../src/shared/lockout";
import { FakeMailer } from "../src/shared/mail";
import { accountsDb } from "./accounts-helper";
import { createD1 } from "./d1-sqlite.mjs";

const BASE = "https://app.plainlab.dev";
const LOCAL = "http://localhost:8789";
const NOW = Date.parse("2026-12-04T10:00:00Z");
const CLIENT_ID = "test-client.apps.googleusercontent.com";

let env: Env;
let accounts: ReturnType<typeof createD1>;
let mailer: FakeMailer;

beforeEach(() => {
  accounts = accountsDb();
  env = {
    ACCOUNTS_DB: accounts,
    RRA_DB: createD1("apps/app/migrations/rra"),
    SHORTLETS_DB: createD1("apps/app/migrations/short-lets"),
    CBAM_DB: createD1("apps/app/migrations/cbam"),
    ALLOWED_ORIGINS: "",
  };
  mailer = new FakeMailer();
  clearJwksCache();
});

interface Opts { method?: string; body?: unknown; cookie?: string; csrf?: string; origin?: string | null; ip?: string; now?: number; base?: string; google?: OidcProvider | null; form?: Record<string, string> }
async function call(path: string, o: Opts = {}) {
  const base = o.base ?? BASE;
  const headers: Record<string, string> = { "cf-connecting-ip": o.ip ?? "203.0.113.1" };
  if (o.origin !== null) headers.origin = o.origin ?? base;
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf) headers["x-csrf-token"] = o.csrf;
  let body: string | undefined;
  if (o.form) { headers["content-type"] = "application/x-www-form-urlencoded"; body = new URLSearchParams(o.form).toString(); }
  else if (o.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(o.body); }
  const res = await handleAccounts(new Request(base + path, { method: o.method ?? (body ? "POST" : "GET"), headers, body, redirect: "manual" }), env, o.now ?? NOW, {
    mailer,
    ...(o.google !== undefined ? { google: o.google } : {}),
  });
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, text, headers: res.headers, location: res.headers.get("location") ?? "", cookies: res.headers.getSetCookie() };
}
const cookieValue = (cookies: string[], name: string) => cookies.find((c) => c.startsWith(`${name}=`))?.split(";")[0].slice(name.length + 1) ?? null;

// ---------- a test Google whose token endpoint returns whatever the test forges ----------

type Forge = (o: { nonce: string; now: number }) => Promise<string>;
const claimsFor = (o: { nonce: string; now: number }, extra: Record<string, unknown> = {}) => {
  const t = Math.floor(o.now / 1000);
  return { iss: "https://accounts.google.com", aud: CLIENT_ID, azp: CLIENT_ID, sub: "1234567890", email: "robin@example.co.uk", email_verified: true, name: "Robin Lee", nonce: o.nonce, iat: t, exp: t + 3600, ...extra };
};
function testGoogle(forge: Forge, seen: { verifier?: string; redirectUri?: string } = {}): OidcProvider & { nonce?: string } {
  const p: OidcProvider & { nonce?: string } = {
    id: "google",
    label: "Google",
    issuers: ["https://accounts.google.com", "accounts.google.com"],
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.example/token",
    jwksUri: "https://oauth2.example/certs",
    clientId: CLIENT_ID,
    clientSecret: "test-secret",
    scopes: ["openid", "email", "profile"],
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://oauth2.example/certs") return Response.json({ keys: [(await fakeKeys()).publicJwk] });
      const form = new URLSearchParams(String(init?.body));
      seen.verifier = form.get("code_verifier") ?? "";
      seen.redirectUri = form.get("redirect_uri") ?? "";
      return Response.json({ id_token: await forge({ nonce: p.nonce!, now: NOW }) });
    }) as typeof fetch,
  };
  return p;
}

/** Starts the Google flow and returns what the browser carries to Google and back. */
async function startGoogle(google: OidcProvider & { nonce?: string }, next = "/rra/") {
  const r = await call(`/auth/google/start?next=${encodeURIComponent(next)}`, { google });
  expect(r.status).toBe(302);
  const to = new URL(r.location);
  google.nonce = to.searchParams.get("nonce")!;
  return { to, state: to.searchParams.get("state")!, flow: cookieValue(r.cookies, "__Host-plainlab_oidc")!, setCookie: r.cookies[0] };
}
const back = (google: OidcProvider, s: { state: string; flow: string }, extra = "code=good-code") =>
  call(`/auth/google/callback?state=${encodeURIComponent(s.state)}&${extra}`, { google, cookie: `__Host-plainlab_oidc=${s.flow}` });

async function googleSignIn(forge: Forge = async (o) => signJwt(claimsFor(o)), next = "/rra/") {
  const g = testGoogle(forge);
  const s = await startGoogle(g, next);
  return back(g, s);
}

describe("Google sign-in: the authorization request", () => {
  it("sends state, nonce and a PKCE S256 challenge, asks only for openid email profile, and binds the flow to this browser", async () => {
    const seen: { verifier?: string; redirectUri?: string } = {};
    const g = testGoogle(async (o) => signJwt(claimsFor(o)), seen);
    const s = await startGoogle(g);
    expect(s.to.origin + s.to.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(s.to.searchParams)).toMatchObject({
      client_id: CLIENT_ID, response_type: "code", scope: "openid email profile", redirect_uri: `${BASE}/auth/google/callback`, code_challenge_method: "S256",
    });
    expect(s.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(g.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(s.to.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(s.setCookie).toMatch(/^__Host-plainlab_oidc=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/);
    // Only hashes of the state and browser token are stored.
    const row = accounts.raw.prepare("SELECT state_hash, browser_hash FROM oidc_flows").get() as { state_hash: string; browser_hash: string };
    expect(row.state_hash).not.toBe(s.state);
    expect(row.browser_hash).not.toBe(s.flow);

    const r = await back(g, s);
    expect([r.status, r.location]).toEqual([302, "/rra/"]);
    // The verifier sent to the token endpoint matches the challenge sent to Google.
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(seen.verifier!)));
    expect(Buffer.from(digest).toString("base64url")).toBe(s.to.searchParams.get("code_challenge"));
    expect(seen.redirectUri).toBe(`${BASE}/auth/google/callback`);
  });

  it("refuses a callback whose state doesn't match, comes without this browser's flow cookie, is replayed or has expired", async () => {
    const g = testGoogle(async (o) => signJwt(claimsFor(o)));
    const s = await startGoogle(g);
    expect((await back(g, { ...s, state: "x".repeat(43) })).location).toBe("/?error=state");
    expect((await call(`/auth/google/callback?state=${s.state}&code=c`, { google: g })).location).toBe("/?error=state");
    const s2 = await startGoogle(g);
    expect((await back(g, { state: s2.state, flow: s.flow })).location).toBe("/?error=state"); // another browser's cookie
    const s3 = await startGoogle(g);
    expect((await back(g, s3)).location).toBe("/rra/");
    expect((await back(g, s3)).location).toBe("/?error=state"); // used once
    const s4 = await startGoogle(g);
    const late = await call(`/auth/google/callback?state=${s4.state}&code=c`, { google: g, cookie: `__Host-plainlab_oidc=${s4.flow}`, now: NOW + 10 * 60_000 + 1 });
    expect(late.location).toBe("/?error=state");
    expect(accounts.raw.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 1 });
  });

  it("goes back to the sign-in page when the person cancels at Google, and when Google isn't set up", async () => {
    const g = testGoogle(async (o) => signJwt(claimsFor(o)));
    const s = await startGoogle(g, "/cbam/");
    expect((await back(g, s, "error=access_denied")).location).toBe("/?error=google_cancelled&next=%2Fcbam%2F");
    expect((await call("/auth/google/start", { google: null })).location).toBe("/?error=google_off");
    expect((await call("/api/me", { google: null })).data).toEqual({ ok: true, signed_in: false, google: false });
  });
});

describe("Google sign-in: ID token checks", () => {
  const refused = async (forge: Forge) => {
    const r = await googleSignIn(forge);
    expect(r.status).toBe(302);
    expect(r.cookies.some((c) => c.startsWith("__Host-plainlab_sid="))).toBe(false);
    expect(accounts.raw.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 0 });
    return new URL(r.location, BASE).searchParams.get("error");
  };

  it("accepts a good token and creates the account with the Google name", async () => {
    const r = await googleSignIn();
    expect(r.location).toBe("/rra/");
    expect(cookieValue(r.cookies, "__Host-plainlab_sid")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.cookies.find((c) => c.startsWith("__Host-plainlab_sid="))).toMatch(/; Path=\/; Max-Age=1209600; HttpOnly; Secure; SameSite=Lax$/);
    expect(accounts.raw.prepare("SELECT email, name FROM users").all()).toEqual([{ email: "robin@example.co.uk", name: "Robin Lee" }]);
    expect(accounts.raw.prepare("SELECT provider, subject, email, email_verified FROM identities").all()).toEqual([{ provider: "google", subject: "1234567890", email: "robin@example.co.uk", email_verified: 1 }]);
  });
  it("accepts the issuer without https:// too, as Google documents", async () => {
    expect((await googleSignIn(async (o) => signJwt(claimsFor(o, { iss: "accounts.google.com" })))).location).toBe("/rra/");
  });
  it("refuses a token signed by a key Google doesn't publish", async () => {
    const stranger = await strangerKeys();
    expect(await refused(async (o) => signJwt(claimsFor(o), { key: stranger }))).toBe("bad_signature");
  });
  it("refuses a tampered payload, alg none/HS256 and a missing kid", async () => {
    expect(await refused(async (o) => {
      const [h, , sig] = (await signJwt(claimsFor(o))).split(".");
      return [h, Buffer.from(JSON.stringify(claimsFor(o, { email: "attacker@example.com" }))).toString("base64url"), sig].join(".");
    })).toBe("bad_signature");
    expect(await refused(async (o) => signJwt(claimsFor(o), { header: { alg: "none" } }))).toBe("bad_signature");
    expect(await refused(async (o) => signJwt(claimsFor(o), { header: { alg: "HS256" } }))).toBe("bad_signature");
    expect(await refused(async (o) => signJwt(claimsFor(o), { header: { kid: undefined } }))).toBe("bad_signature");
  });
  it("refuses the wrong issuer or audience", async () => {
    expect(await refused(async (o) => signJwt(claimsFor(o, { iss: "https://evil.example" })))).toBe("bad_issuer");
    expect(await refused(async (o) => signJwt(claimsFor(o, { aud: "another-client.apps.googleusercontent.com" })))).toBe("bad_audience");
    expect(await refused(async (o) => signJwt(claimsFor(o, { aud: [CLIENT_ID, "other"], azp: "other" })))).toBe("bad_audience");
  });
  it("refuses an expired token, or one issued too long ago or in the future", async () => {
    const t = Math.floor(NOW / 1000);
    expect(await refused(async (o) => signJwt(claimsFor(o, { iat: t - 7200, exp: t - 3600 })))).toBe("expired");
    expect(await refused(async (o) => signJwt(claimsFor(o, { iat: t - 3600, exp: t + 60 })))).toBe("expired");
    expect(await refused(async (o) => signJwt(claimsFor(o, { iat: t + 600, exp: t + 4200 })))).toBe("expired");
  });
  it("refuses a token for another sign-in (nonce)", async () => {
    expect(await refused(async (o) => signJwt(claimsFor(o, { nonce: "a-different-nonce" })))).toBe("bad_nonce");
    expect(await refused(async (o) => signJwt({ ...claimsFor(o), nonce: undefined }))).toBe("bad_nonce");
  });
  it("refuses an email Google hasn't verified, or no email at all", async () => {
    expect(await refused(async (o) => signJwt(claimsFor(o, { email_verified: false })))).toBe("email_unverified");
    expect(await refused(async (o) => signJwt({ ...claimsFor(o), email_verified: undefined }))).toBe("email_unverified");
    expect(await refused(async (o) => signJwt({ ...claimsFor(o), email: undefined }))).toBe("no_email");
  });
  it("sends a failed sign-in back with where it was going", async () => {
    const r = await googleSignIn(async (o) => signJwt(claimsFor(o, { email_verified: false })), "/short-lets/#/dashboard");
    expect(r.location).toBe("/?error=email_unverified&next=%2Fshort-lets%2F%23%2Fdashboard");
  });
});

describe("the fake Google provider (localhost only)", () => {
  it("is off unless FAKE_GOOGLE=1 and the request is to localhost", async () => {
    expect((await call("/auth/fake-google/authorize", { base: LOCAL })).status).toBe(404);
    env.FAKE_GOOGLE = "1";
    expect((await call("/auth/fake-google/authorize")).status).toBe(404); // app.plainlab.dev
    expect((await call("/auth/google/start")).location).toBe("/?error=google_off");
  });

  it("signs Sam Taylor in end to end: picker, code, token exchange with PKCE, signed ID token", async () => {
    env.FAKE_GOOGLE = "1";
    const start = await call("/auth/google/start?next=/short-lets/", { base: LOCAL });
    const to = new URL(start.location);
    expect(to.origin + to.pathname).toBe(`${LOCAL}/auth/fake-google/authorize`);
    expect(to.searchParams.get("client_id")).toBe(FAKE_CLIENT_ID);
    const flow = cookieValue(start.cookies, "__Host-plainlab_oidc")!;
    const picker = await call(to.pathname + to.search, { base: LOCAL });
    expect(picker.status).toBe(200);
    expect(picker.text).toContain("Sam Taylor");
    expect(picker.text).toContain(SAM.email);
    // A tampered request is refused before the picker.
    const bad = new URL(to); bad.searchParams.set("redirect_uri", "https://evil.example/cb");
    expect((await call(bad.pathname + bad.search, { base: LOCAL })).status).toBe(400);

    const chosen = await call("/auth/fake-google/authorize", { base: LOCAL, form: { ...Object.fromEntries(to.searchParams), account: "sam" } });
    expect(chosen.status).toBe(303);
    const cb = new URL(chosen.location);
    expect(cb.searchParams.get("state")).toBe(to.searchParams.get("state"));
    const done = await call(cb.pathname + cb.search, { base: LOCAL, cookie: `__Host-plainlab_oidc=${flow}` });
    expect([done.status, done.location]).toEqual([302, "/short-lets/"]);
    const sid = cookieValue(done.cookies, "__Host-plainlab_sid")!;
    expect((await call("/api/me", { base: LOCAL, cookie: `__Host-plainlab_sid=${sid}` })).data).toMatchObject({ signed_in: true, user: { email: "sam@example.co.uk", name: "Sam Taylor" }, methods: ["google"] });
    expect(accounts.raw.prepare("SELECT subject FROM identities").get()).toEqual({ subject: "fake-sam-taylor" });
    expect(fakeIssuer(LOCAL)).toBe(`${LOCAL}/auth/fake-google`);
    // The code works once.
    expect((await call(cb.pathname + cb.search, { base: LOCAL, cookie: `__Host-plainlab_oidc=${flow}` })).location).toBe("/?error=state");
  });

  it("can sign in an unverified address, which is refused", async () => {
    env.FAKE_GOOGLE = "1";
    const start = await call("/auth/google/start", { base: LOCAL });
    const to = new URL(start.location);
    const chosen = await call("/auth/fake-google/authorize", { base: LOCAL, form: { ...Object.fromEntries(to.searchParams), account: "custom", name: "Alex", email: "alex@example.com" } });
    const cb = new URL(chosen.location);
    const done = await call(cb.pathname + cb.search, { base: LOCAL, cookie: `__Host-plainlab_oidc=${cookieValue(start.cookies, "__Host-plainlab_oidc")}` });
    expect(done.location).toBe("/?error=email_unverified");
  });
});

// ---------- email one-time code ----------

const codeFromMail = () => /\b(\d{6})\b/.exec(mailer.sent.at(-1)!.text)![1];
async function emailSignIn(email = "robin@example.co.uk", next?: string) {
  expect((await call("/api/auth/email/start", { body: { email } })).status).toBe(200);
  const r = await call("/api/auth/email/verify", { body: { email, code: codeFromMail(), next } });
  expect(r.status).toBe(200);
  return { cookie: `__Host-plainlab_sid=${cookieValue(r.cookies, "__Host-plainlab_sid")}`, csrf: r.data.csrf as string, next: r.data.next as string };
}

describe("email one-time code", () => {
  it("emails a six-digit code that signs in once, and stores only its hash", async () => {
    const r = await call("/api/auth/email/start", { body: { email: " Robin@Example.co.uk " } });
    expect(r.data).toEqual({ ok: true, message: "We've sent a six-digit code to robin@example.co.uk. It works for 10 minutes." });
    expect(mailer.sent[0]).toMatchObject({ to: "robin@example.co.uk", kind: "signin_code" });
    const code = codeFromMail();
    expect(mailer.sent[0].subject).toBe(`${code} is your PlainLab sign-in code`);
    expect(JSON.stringify(accounts.raw.prepare("SELECT * FROM email_codes").all())).not.toContain(code);
    const ok = await call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code: ` ${code.slice(0, 3)} ${code.slice(3)} `, next: "/cbam/" } });
    expect(ok.status).toBe(200);
    expect(ok.data).toMatchObject({ ok: true, next: "/cbam/" });
    expect(ok.cookies[0]).toMatch(/^__Host-plainlab_sid=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=1209600; HttpOnly; Secure; SameSite=Lax$/);
    expect((await call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code } })).data.error).toBe("code_invalid");
  });
  it("validates the email and the code's shape", async () => {
    expect((await call("/api/auth/email/start", { body: { email: "nope" } })).data.errors.email).toMatch(/Enter an email address/);
    expect((await call("/api/auth/email/verify", { body: { email: "a@example.com", code: "12345" } })).data.errors.code).toMatch(/six-digit/);
    expect(mailer.sent).toHaveLength(0);
  });
  it("only the latest code works, and codes expire after 10 minutes", async () => {
    await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" } });
    const first = codeFromMail();
    await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" } });
    const second = codeFromMail();
    if (first !== second) expect((await call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code: first } })).status).toBe(400);
    expect((await call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code: second }, now: NOW + 10 * 60_000 + 1 })).status).toBe(400);
  });
  it("M1: a stranger's wrong guesses don't burn the owner's code, even if they arrive at once", async () => {
    await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" }, ip: "203.0.113.1" });
    const code = codeFromMail();
    const wrong = code === "000000" ? "111111" : "000000";
    // 8 parallel wrong guesses from one other network: only PAIR_FAILURE_LIMIT are checked, then 429.
    const burst = await Promise.all(Array.from({ length: 8 }, () => call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code: wrong }, ip: "198.51.100.66" })));
    expect(burst.filter((r) => r.status === 400)).toHaveLength(PAIR_FAILURE_LIMIT);
    expect(burst.filter((r) => r.status === 429)).toHaveLength(8 - PAIR_FAILURE_LIMIT);
    // The stranger is locked; the owner's code still works from their own network.
    expect((await call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code }, ip: "198.51.100.66" })).status).toBe(429);
    expect((await call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code }, ip: "203.0.113.1" })).status).toBe(200);
  });
  it("M1: a stranger asking for codes doesn't replace the owner's code or use up their requests", async () => {
    await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" }, ip: "203.0.113.1" });
    const own = codeFromMail();
    for (let i = 0; i < CODE_PAIR_LIMIT; i++) expect((await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" }, ip: "198.51.100.66" })).status).toBe(200);
    expect((await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" }, ip: "198.51.100.66" })).status).toBe(429);
    // The owner's code still signs in, and the owner can still ask for more.
    expect((await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" }, ip: "203.0.113.1" })).status).toBe(200);
    const newest = codeFromMail();
    if (newest !== own) expect((await call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code: own }, ip: "203.0.113.1" })).status).toBe(400);
    expect((await call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code: newest }, ip: "203.0.113.1" })).status).toBe(200);
    // Signing in uses up every code for the address, including the stranger's.
    expect(accounts.raw.prepare("SELECT COUNT(*) AS n FROM email_codes").get()).toEqual({ n: 0 });
  });
  it("M1: the owner's first code survives a stranger's request", async () => {
    await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" }, ip: "203.0.113.1" });
    const own = codeFromMail();
    await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" }, ip: "198.51.100.66" });
    expect((await call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code: own }, ip: "203.0.113.1" })).status).toBe(200);
  });
  it("M1: a code works once, even when two right answers arrive at once", async () => {
    await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" } });
    const code = codeFromMail();
    const both = await Promise.all([1, 2].map(() => call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code } })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
  });
  it("M1: keeps a lockout per network, and a safety cap per address across networks", async () => {
    // One network trying many addresses.
    for (let i = 0; i < IP_FAILURE_LIMIT; i++) expect((await call("/api/auth/email/verify", { body: { email: `x${i}@example.com`, code: "123456" }, ip: "192.0.2.9" })).status).toBe(400);
    expect((await call("/api/auth/email/verify", { body: { email: "y@example.com", code: "123456" }, ip: "192.0.2.9" })).status).toBe(429);
    // Many networks trying one address: stopped at EMAIL_FAILURE_LIMIT, well above one person's tries.
    expect(EMAIL_FAILURE_LIMIT).toBeGreaterThanOrEqual(4 * PAIR_FAILURE_LIMIT);
    for (let i = 0; i < EMAIL_FAILURE_LIMIT; i++)
      expect((await call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code: "123456" }, ip: `198.51.${100 + Math.floor(i / PAIR_FAILURE_LIMIT)}.1` })).status).toBe(400);
    expect((await call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code: "123456" }, ip: "203.0.113.200" })).status).toBe(429);
    // 15 minutes later it's open again.
    expect((await call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code: "123456" }, ip: "203.0.113.200", now: NOW + 15 * 60_000 + 1 })).status).toBe(400);
  });
  it("keeps the email + network lockout: 5 wrong codes lock that pair for 15 minutes, not others", async () => {
    await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" } });
    for (let i = 0; i < PAIR_FAILURE_LIMIT; i++)
      expect((await call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code: "999999" === codeFromMail() ? "888888" : "999999" }, ip: "198.51.100.7" })).status).toBe(400);
    await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" }, ip: "192.0.2.5" });
    const code = codeFromMail();
    const locked = await call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code }, ip: "198.51.100.7" });
    expect([locked.status, locked.headers.get("retry-after")]).toEqual([429, "900"]);
    expect((await call("/api/auth/email/verify", { body: { email: "robin@example.co.uk", code }, ip: "203.0.113.50" })).status).toBe(200);
  });
  it("M2: limits codes per network (15 minutes and day) and per address (safety caps)", async () => {
    for (let i = 0; i < CODE_IP_LIMIT; i++) expect((await call("/api/auth/email/start", { body: { email: `x${i}@example.com` }, ip: "192.0.2.77" })).status).toBe(200);
    expect((await call("/api/auth/email/start", { body: { email: "new@example.com" }, ip: "192.0.2.77" })).data.error).toBe("rate_limited");
    // Spread over the day, one network still stops at its daily cap.
    let sent = CODE_IP_LIMIT;
    for (let w = 1; sent < CODE_IP_DAILY_LIMIT; w++)
      for (let i = 0; i < CODE_IP_LIMIT && sent < CODE_IP_DAILY_LIMIT; i++, sent++)
        expect((await call("/api/auth/email/start", { body: { email: `d${w}-${i}@example.com` }, ip: "192.0.2.77", now: NOW + w * 16 * 60_000 })).status).toBe(200);
    expect((await call("/api/auth/email/start", { body: { email: "late@example.com" }, ip: "192.0.2.77", now: NOW + 5 * 3600_000 })).status).toBe(429);
    // One address, many networks: the hourly safety cap, then the daily one.
    for (let i = 0; i < CODE_EMAIL_LIMIT; i++) expect((await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" }, ip: `198.51.100.${i}` })).status).toBe(200);
    const capped = await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" }, ip: "198.51.100.99" });
    expect([capped.status, capped.data.error, capped.headers.get("retry-after")]).toEqual([429, "email_limit", "3600"]);
    for (let i = 0; i < CODE_EMAIL_DAILY_LIMIT - CODE_EMAIL_LIMIT; i++)
      expect((await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" }, ip: `198.51.101.${i}`, now: NOW + 2 * 3600_000 })).status).toBe(200);
    expect((await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" }, ip: "198.51.102.1", now: NOW + 4 * 3600_000 })).data.error).toBe("email_limit");
  });
  it("M2: sign-in codes have their own daily budget, and a used-up day points to Google", async () => {
    env.SIGNIN_MAIL_DAILY_LIMIT = "2";
    const google = testGoogle(async (o) => signJwt(claimsFor(o)));
    for (let i = 0; i < 2; i++) expect((await call("/api/auth/email/start", { body: { email: `p${i}@example.com` }, ip: `198.51.100.${i}`, google })).status).toBe(200);
    const r = await call("/api/auth/email/start", { body: { email: "p9@example.com" }, ip: "198.51.100.9", google });
    expect([r.status, r.data.error]).toEqual([503, "mail_capped"]);
    expect(r.data.message).toMatch(/as many sign-in emails as we can today.*Continue with Google/);
    // Without Google, it doesn't offer it.
    expect((await call("/api/auth/email/start", { body: { email: "p8@example.com" }, ip: "198.51.100.8", google: null })).data.message).not.toMatch(/Google/);
    // Resend's own quota answer also counts as a used-up day, and doesn't keep a code.
    env.SIGNIN_MAIL_DAILY_LIMIT = "50";
    mailer.next.push({ ok: false, reason: "capped", status: 429 });
    expect((await call("/api/auth/email/start", { body: { email: "p7@example.com" }, ip: "198.51.100.7", now: NOW + 86_400_000 })).data.error).toBe("mail_capped");
    expect(accounts.raw.prepare("SELECT COUNT(*) AS n FROM email_codes WHERE email = 'p7@example.com'").get()).toEqual({ n: 0 });
  });
  it("says so when the email can't be sent, and doesn't count it against the address", async () => {
    mailer.next.push({ ok: false, reason: "error", status: 500 });
    expect((await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" } })).status).toBe(503);
    expect(accounts.raw.prepare("SELECT COUNT(*) AS n FROM email_codes").get()).toEqual({ n: 0 });
    for (let i = 0; i < CODE_PAIR_LIMIT; i++) expect((await call("/api/auth/email/start", { body: { email: "robin@example.co.uk" } })).status).toBe(200);
  });
});

describe("account linking", () => {
  it("links Google and the email code to one account by verified email, whichever comes first", async () => {
    const e = await emailSignIn();
    const g = await googleSignIn();
    expect(g.location).toBe("/rra/");
    expect(accounts.raw.prepare("SELECT id, email, name FROM users").all()).toEqual([{ id: 1, email: "robin@example.co.uk", name: "Robin Lee" }]);
    expect((await call("/api/me", { cookie: e.cookie })).data.methods).toEqual(["email", "google"]);
    // A second Google account with a different address is a different PlainLab account.
    await googleSignIn(async (o) => signJwt(claimsFor(o, { sub: "999", email: "other@example.com" })));
    expect(accounts.raw.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 2 });
  });
  it("keeps the same account when the Google address changes (matched by Google account ID)", async () => {
    await googleSignIn();
    await googleSignIn(async (o) => signJwt(claimsFor(o, { email: "robin.lee@example.co.uk" })));
    expect(accounts.raw.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 1 });
    expect(accounts.raw.prepare("SELECT email FROM identities").get()).toEqual({ email: "robin.lee@example.co.uk" });
  });
});

// ---------- one session everywhere ----------

const app = (fn: typeof rraApi | typeof shortLetsApi | typeof cbamApi, prefix: string) => async (path: string, o: { cookie: string; csrf?: string; body?: unknown }) => {
  const headers: Record<string, string> = { origin: BASE, cookie: o.cookie, "cf-connecting-ip": "203.0.113.1" };
  if (o.csrf) headers["x-csrf-token"] = o.csrf;
  if (o.body !== undefined) headers["content-type"] = "application/json";
  const res = await (fn as typeof rraApi)(new Request(`${BASE}${prefix}/api${path}`, { method: o.body !== undefined ? "POST" : "GET", headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined }), env as any, NOW, { mailer, waitUntil: () => {} });
  return { status: res.status, data: (await res.json()) as any };
};
const rra = app(rraApi, "/rra");
const shortLets = app(shortLetsApi, "/short-lets");
const cbam = app(cbamApi, "/cbam");

describe("one session for the launcher and every app", () => {
  it("signs in once, starts each app from the same account, and the launcher shows their plans", async () => {
    const a = await emailSignIn();
    const me = await call("/api/me", { cookie: a.cookie });
    expect(me.data).toMatchObject({ signed_in: true, csrf: a.csrf, user: { email: "robin@example.co.uk" } });
    expect((await call("/api/apps", { cookie: a.cookie })).data.apps).toEqual([
      { id: "rra", started: false, path: "/rra/" },
      { id: "short-lets", started: false, path: "/short-lets/" },
      { id: "cbam", started: false, path: "/cbam/" },
    ]);
    for (const [api, name] of [[rra, "rra"], [shortLets, "short-lets"], [cbam, "cbam"]] as const) {
      expect((await api("/session", a)).data).toMatchObject({ signed_in: true, started: false, csrf: a.csrf });
      expect((await api("/start", { ...a, body: { terms: true } })).status).toBe(201);
      expect((await api("/session", a)).data, name).toMatchObject({ signed_in: true, started: true });
    }
    const apps = (await call("/api/apps", { cookie: a.cookie })).data.apps;
    expect(apps.map((x: any) => [x.id, x.started, x.phase, x.trial_day])).toEqual([
      ["rra", true, "trial", 1],
      ["short-lets", true, "trial", 1],
      ["cbam", true, "trial", 1],
    ]);
    expect(apps[2]).toMatchObject({ trial_days: 45 });
    // Each app keyed its own row by the account id.
    for (const db of [env.SHORTLETS_DB, env.CBAM_DB, env.RRA_DB] as ReturnType<typeof createD1>[])
      expect(db.raw.prepare("SELECT id FROM users").all()).toEqual([{ id: 1 }]);
  });

  it("signs out of the launcher and every app at once", async () => {
    const a = await emailSignIn();
    await rra("/start", { ...a, body: { terms: true } });
    await cbam("/start", { ...a, body: { terms: true } });
    const out = await call("/api/auth/signout", { method: "POST", cookie: a.cookie, csrf: a.csrf });
    expect(out.status).toBe(200);
    expect(out.cookies[0]).toBe("__Host-plainlab_sid=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax");
    expect((await call("/api/me", { cookie: a.cookie })).data.signed_in).toBe(false);
    expect((await rra("/landlords", a)).status).toBe(401);
    expect((await cbam("/log", a)).status).toBe(401);
    expect((await shortLets("/session", a)).data.signed_in).toBe(false);
  });

  it("signs out from inside an app too, which ends the launcher session", async () => {
    const a = await emailSignIn();
    await shortLets("/start", { ...a, body: { terms: true } });
    expect((await shortLets("/signout", { ...a, body: {} })).status).toBe(200);
    expect((await call("/api/me", { cookie: a.cookie })).data.signed_in).toBe(false);
  });

  it("'everywhere' ends the account's sessions on every device, and only that account's", async () => {
    const laptop = await emailSignIn();
    const phone = await emailSignIn();
    const someoneElse = await emailSignIn("other@example.com");
    expect((await call("/api/auth/signout", { body: { everywhere: true }, cookie: laptop.cookie, csrf: laptop.csrf })).status).toBe(200);
    expect((await call("/api/me", { cookie: phone.cookie })).data.signed_in).toBe(false);
    expect((await call("/api/me", { cookie: someoneElse.cookie })).data.signed_in).toBe(true);
  });

  it("ends the old session on the server when someone else signs in on the same browser", async () => {
    const a = await emailSignIn();
    expect((await call("/api/auth/email/start", { body: { email: "other@example.com" }, cookie: a.cookie })).status).toBe(200);
    const b = await call("/api/auth/email/verify", { body: { email: "other@example.com", code: codeFromMail() }, cookie: a.cookie });
    expect(b.status).toBe(200);
    expect((await call("/api/me", { cookie: a.cookie })).data.signed_in).toBe(false);
    expect((await call("/api/me", { cookie: `__Host-plainlab_sid=${cookieValue(b.cookies, "__Host-plainlab_sid")}` })).data.user.email).toBe("other@example.com");
    expect(accounts.raw.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 1 });
  });
  it("does the same through Google", async () => {
    const a = await emailSignIn("other@example.com");
    const g = testGoogle(async (o) => signJwt(claimsFor(o)));
    const s = await startGoogle(g);
    const r = await call(`/auth/google/callback?state=${encodeURIComponent(s.state)}&code=good-code`, { google: g, cookie: `__Host-plainlab_oidc=${s.flow}; ${a.cookie}` });
    expect(r.status).toBe(302);
    expect((await call("/api/me", { cookie: a.cookie })).data.signed_in).toBe(false);
  });
});

describe("CSRF and origin", () => {
  it("needs the session's CSRF token and this site's origin for state changes", async () => {
    const a = await emailSignIn();
    const other = await emailSignIn("other@example.com");
    expect((await call("/api/auth/signout", { method: "POST", cookie: a.cookie })).data.error).toBe("csrf");
    expect((await call("/api/auth/signout", { method: "POST", cookie: a.cookie, csrf: other.csrf })).data.error).toBe("csrf");
    expect((await call("/api/auth/signout", { method: "POST", cookie: a.cookie, csrf: a.csrf, origin: "https://evil.example" })).data.error).toBe("origin");
    expect((await call("/api/auth/email/start", { body: { email: "x@example.com" }, origin: "https://evil.example" })).status).toBe(403);
    expect((await call("/api/auth/email/start", { body: { email: "x@example.com" }, origin: null })).status).toBe(403);
    expect((await rra("/start", { cookie: a.cookie, body: { terms: true } })).status).toBe(403);
    expect((await rra("/start", { cookie: a.cookie, csrf: other.csrf, body: { terms: true } })).status).toBe(403);
    expect((await call("/api/me", { cookie: a.cookie })).data.signed_in).toBe(true);
  });
  it("answers 401 for launcher data when signed out", async () => {
    expect((await call("/api/apps")).status).toBe(401);
  });
});

describe("where sign-in may send the browser next", () => {
  it("allows the launcher and the three apps, nothing else", () => {
    for (const ok of ["/", "/rra/", "/rra/landlords", "/short-lets/#/dashboard", "/cbam/#/log", "/?error=x"]) expect(safeNext(ok)).toBe(ok);
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "/rra/../admin", "/admin", "/rra//x", "javascript:alert(1)", "", null, 3, "/" + "a".repeat(400)])
      expect(safeNext(bad)).toBe("/");
  });
  it("is carried through the Google flow and the email code", async () => {
    expect((await googleSignIn(undefined, "https://evil.example")).location).toBe("/");
    expect((await emailSignIn("robin@example.co.uk", "//evil.example")).next).toBe("/");
  });
});
