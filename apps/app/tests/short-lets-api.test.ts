import { beforeEach, describe, expect, it } from "vitest";
import { BAD_SIGNIN, handleApi, SIGNUP_REFUSED, type Env } from "../src/short-lets/api";
import { IP_FAILURE_LIMIT, PAIR_FAILURE_LIMIT, SESSION_TTL_MS, SIGNUP_LIMIT } from "../src/short-lets/auth";
import { createD1 } from "./d1-sqlite.mjs";

const BASE = "https://app.plainlab.dev";
const NOW = Date.parse("2026-12-04T10:00:00Z");
let env: Env;
let db: ReturnType<typeof createD1>;

beforeEach(() => {
  db = createD1("apps/app/migrations/short-lets");
  env = { SHORTLETS_DB: db, ALLOWED_ORIGINS: "" };
});

interface Opts { method?: string; body?: unknown; cookie?: string; csrf?: string; origin?: string | null; ip?: string; now?: number }
async function call(path: string, o: Opts = {}) {
  const headers: Record<string, string> = { "cf-connecting-ip": o.ip ?? "203.0.113.1" };
  if (o.origin !== null) headers.origin = o.origin ?? BASE;
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf) headers["x-csrf-token"] = o.csrf;
  let body: string | undefined;
  if (o.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(o.body); }
  const res = await handleApi(new Request(BASE + "/short-lets/api" + path, { method: o.method ?? (body ? "POST" : "GET"), headers, body }), env, o.now ?? NOW);
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, headers: res.headers, text };
}

async function signup(email = "host@example.com", ip?: string) {
  const r = await call("/signup", { body: { email, password: "a good password" }, ip });
  expect(r.status).toBe(201);
  return { cookie: r.headers.get("set-cookie")!.split(";")[0], csrf: r.data.csrf as string };
}
type Auth = Awaited<ReturnType<typeof signup>>;
const as = (a: Auth, o: Opts = {}): Opts => ({ cookie: a.cookie, csrf: a.csrf, ...o });

const HEATHER = { name: "Heather Cottage", nation: "scotland", address1: "1 Sample Street", town: "Exampleton", postcode: "zz11zz", council: "Highland Council", max_guests: 6, let_type: "secondary_letting" };
const HARBOUR = { ...HEATHER, name: "Harbour Flat", council: "Stirling Council", let_type: "home_letting" };
const MILL = { name: "Mill House", nation: "england", address1: "3 Sample Mill Lane", postcode: "ZZ3 3ZZ", council: "", max_guests: 8 };

async function addProperty(a: Auth, body: object = HEATHER) {
  const r = await call("/properties", as(a, { body }));
  expect(r.status).toBe(201);
  return r.data.property.id as number;
}

describe("accounts", () => {
  it("signs up with its own host-only session cookie, separate from RRA, and stores only hashes", async () => {
    const r = await call("/signup", { body: { email: "Host@Example.com", password: "a good password" } });
    expect(r.status).toBe(201);
    expect(r.headers.get("set-cookie")).toMatch(/^__Host-sl_sid=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=1209600; HttpOnly; Secure; SameSite=Lax$/);
    expect(r.data).toMatchObject({ ok: true, user: { email: "host@example.com" } });
    const token = r.headers.get("set-cookie")!.split(";")[0].split("=")[1];
    const s = db.raw.prepare("SELECT token_hash FROM sessions").get() as { token_hash: string };
    expect(s.token_hash).not.toBe(token);
    expect((db.raw.prepare("SELECT password_hash FROM users").get() as any).password_hash).toMatch(/^pbkdf2-sha256\$100000\$/);
  });
  it("validates sign-up with the design's messages", async () => {
    const r = await call("/signup", { body: { email: "nope", password: "short" } });
    expect(r.status).toBe(400);
    expect(r.data.errors).toEqual({ email: "Enter an email address like name@example.com.", password: "Use at least 8 characters for your password." });
    expect((await call("/signup", { body: {} })).data.errors).toEqual({ email: "Enter your email address.", password: "Enter your password." });
  });
  it("answers a duplicate email with a generic message that doesn't say the address is registered", async () => {
    await signup();
    const r = await call("/signup", { body: { email: "HOST@example.com", password: "another password" } });
    expect(r.status).toBe(409);
    expect(r.data.errors.email).toBe(SIGNUP_REFUSED);
    expect(SIGNUP_REFUSED).not.toMatch(/already (exists|registered|in use|uses)|is registered|taken/i);
    expect(r.headers.get("set-cookie")).toBeNull();
    expect((db.raw.prepare("SELECT COUNT(*) AS n FROM users").get() as any).n).toBe(1);
  });
  it("signs in, reports the session and signs out", async () => {
    await signup();
    const bad = await call("/signin", { body: { email: "host@example.com", password: "wrong password" } });
    expect([bad.status, bad.data.message]).toEqual([401, BAD_SIGNIN]);
    const r = await call("/signin", { body: { email: "HOST@example.com", password: "a good password" } });
    expect(r.status).toBe(200);
    const a = { cookie: r.headers.get("set-cookie")!.split(";")[0], csrf: r.data.csrf };
    expect((await call("/session", { cookie: a.cookie })).data).toMatchObject({ signed_in: true, csrf: a.csrf, user: { email: "host@example.com" }, today: "2026-12-04" });
    const out = await call("/signout", as(a, { method: "POST" }));
    expect(out.headers.get("set-cookie")).toMatch(/^__Host-sl_sid=; .*Max-Age=0/);
    expect((await call("/session", { cookie: a.cookie })).data.signed_in).toBe(false);
    expect((await call("/dashboard", { cookie: a.cookie })).status).toBe(401);
  });
  it("gives unknown emails and wrong passwords the same answer", async () => {
    await signup();
    const a = await call("/signin", { body: { email: "nobody@example.com", password: "a good password" } });
    const b = await call("/signin", { body: { email: "host@example.com", password: "not the password" } });
    expect([a.status, a.data]).toEqual([b.status, b.data]);
  });
  it("rate-limits sign-in per (email, IP) pair and sign-up per IP", async () => {
    await signup();
    for (let i = 0; i < PAIR_FAILURE_LIMIT; i++)
      expect((await call("/signin", { body: { email: "host@example.com", password: "nope nope" }, ip: "198.51.100.7" })).status).toBe(401);
    // That pair is locked, even with the right password...
    expect((await call("/signin", { body: { email: "host@example.com", password: "a good password" }, ip: "198.51.100.7" })).status).toBe(429);
    // ...but the owner on another network still signs in: there is no email-only lock.
    expect((await call("/signin", { body: { email: "host@example.com", password: "a good password" }, ip: "203.0.113.50" })).status).toBe(200);
    expect((await call("/signin", { body: { email: "host@example.com", password: "a good password" }, ip: "198.51.100.7", now: NOW + 15 * 60_000 + 1 })).status).toBe(200);
    // Failures spread over many addresses don't add up to a lock on the email.
    for (let i = 0; i < 8; i++)
      expect((await call("/signin", { body: { email: "host@example.com", password: "nope nope" }, ip: `198.51.100.${20 + i}` })).status).toBe(401);
    expect((await call("/signin", { body: { email: "host@example.com", password: "a good password" }, ip: "198.51.100.20" })).status).toBe(200);
    for (let i = 0; i < 5; i++) await signup(`u${i}@example.com`, "192.0.2.9");
    expect((await call("/signup", { body: { email: "u9@example.com", password: "a good password" }, ip: "192.0.2.9" })).status).toBe(429);
  });
  it("holds the pair limit under a burst of 30 from one address, and the owner signs in from another", async () => {
    await signup();
    const burst = await Promise.all(
      Array.from({ length: 30 }, (_, i) => call("/signin", { body: { email: "host@example.com", password: `wrong password ${i}` }, ip: "198.51.100.9" })),
    );
    const counts = burst.reduce<Record<number, number>>((m, r) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {});
    expect(counts).toEqual({ 401: 5, 429: 25 });
    expect(PAIR_FAILURE_LIMIT).toBe(5);
    expect((await call("/signin", { body: { email: "host@example.com", password: "a good password" }, ip: "198.51.100.9" })).status).toBe(429);
    expect((await call("/signin", { body: { email: "host@example.com", password: "a good password" }, ip: "198.51.100.10" })).status).toBe(200);
  });
  it("holds the per-IP limit under a burst, and a success gives its slots back", async () => {
    for (let i = 0; i < 3; i++) await signup(`u${i}@example.com`, `192.0.2.${i}`);
    for (let i = 0; i < IP_FAILURE_LIMIT + 2; i++)
      expect((await call("/signin", { body: { email: "u0@example.com", password: "a good password" }, ip: "198.51.100.200" })).status).toBe(200);
    const burst = await Promise.all(
      Array.from({ length: 40 }, (_, i) => call("/signin", { body: { email: `nobody${i}@example.com`, password: "wrong password" }, ip: "198.51.100.200" })),
    );
    expect(burst.filter((r) => r.status === 401)).toHaveLength(IP_FAILURE_LIMIT);
    expect(burst.filter((r) => r.status === 429)).toHaveLength(40 - IP_FAILURE_LIMIT);
    // A request blocked by the IP limit leaves no slot on the email.
    expect((await call("/signin", { body: { email: "u1@example.com", password: "a good password" }, ip: "198.51.100.201" })).status).toBe(200);
  });
  it("holds the sign-up limit under a burst", async () => {
    const burst = await Promise.all(
      Array.from({ length: 12 }, (_, i) => call("/signup", { body: { email: `b${i}@example.com`, password: "a good password" }, ip: "192.0.2.50" })),
    );
    expect(burst.filter((r) => r.status === 201)).toHaveLength(SIGNUP_LIMIT);
    expect(burst.filter((r) => r.status === 429)).toHaveLength(12 - SIGNUP_LIMIT);
  });
  it("expires sessions after 14 days", async () => {
    const a = await signup();
    expect((await call("/dashboard", { cookie: a.cookie, now: NOW + SESSION_TTL_MS - 1 })).status).toBe(200);
    expect((await call("/dashboard", { cookie: a.cookie, now: NOW + SESSION_TTL_MS + 1 })).status).toBe(401);
  });
  it("doesn't accept an RRA session cookie", async () => {
    const a = await signup();
    expect((await call("/dashboard", { cookie: a.cookie.replace("__Host-sl_sid", "__Host-rra_sid") })).status).toBe(401);
  });
});

describe("CSRF and origin", () => {
  it("rejects state changes from another origin, without a CSRF token, or with a non-JSON body", async () => {
    const a = await signup();
    expect((await call("/properties", as(a, { body: HEATHER, origin: "https://evil.example" }))).status).toBe(403);
    expect((await call("/properties", as(a, { body: HEATHER, origin: null }))).status).toBe(403);
    const noToken = await call("/properties", { cookie: a.cookie, body: HEATHER });
    expect([noToken.status, noToken.data.error]).toEqual([403, "csrf"]);
    const form = await handleApi(new Request(BASE + "/short-lets/api/properties", { method: "POST", headers: { origin: BASE, cookie: a.cookie, "x-csrf-token": a.csrf, "content-type": "application/x-www-form-urlencoded" }, body: "name=x" }), env, NOW);
    expect(form.status).toBe(415);
  });
});

describe("account scoping", () => {
  it("answers another account's property, licence, certificates and delete with 404 and changes nothing", async () => {
    const a = await signup("a@example.com");
    const b = await signup("b@example.com");
    const id = await addProperty(a);
    await call(`/properties/${id}/licence`, as(a, { method: "PUT", body: { status: "licensed", licence_number: "SAMPLE-0001", expiry_date: "2027-01-18" } }));
    await call(`/properties/${id}/certificates/gas`, as(a, { method: "PUT", body: { date: "2027-02-10", note: "Engineer booked" } }));

    expect((await call(`/properties/${id}`, { cookie: b.cookie })).status).toBe(404);
    expect((await call(`/properties/${id}`, as(b, { method: "PUT", body: { ...HEATHER, name: "Stolen" } }))).status).toBe(404);
    expect((await call(`/properties/${id}/licence`, as(b, { method: "PUT", body: { status: "licensed", licence_number: "X", expiry_date: "2030-01-01" } }))).status).toBe(404);
    expect((await call(`/properties/${id}/licence`, as(b, { method: "DELETE" }))).status).toBe(404);
    expect((await call(`/properties/${id}/certificates/gas`, as(b, { method: "PUT", body: { date: "2030-01-01" } }))).status).toBe(404);
    expect((await call(`/properties/${id}/certificates/gas`, as(b, { method: "DELETE" }))).status).toBe(404);
    expect((await call(`/properties/${id}`, as(b, { method: "DELETE" }))).status).toBe(404);
    // A missing id gets the same answer.
    expect((await call(`/properties/999999`, { cookie: b.cookie })).status).toBe(404);

    const bDash = (await call("/dashboard", { cookie: b.cookie })).data;
    expect(bDash.properties).toEqual([]);
    expect((await call("/export.csv", { cookie: b.cookie })).text.trim().split("\r\n")).toHaveLength(1);
    expect((await call("/export.ics", { cookie: b.cookie })).text).not.toContain("VEVENT");

    const mine = (await call(`/properties/${id}`, { cookie: a.cookie })).data;
    expect(mine.property.name).toBe("Heather Cottage");
    expect(mine.licence).toMatchObject({ licence_number: "SAMPLE-0001", expiry_date: "2027-01-18" });
    expect(mine.certificates.find((c: any) => c.kind === "gas")).toMatchObject({ date: "2027-02-10", note: "Engineer booked" });
  });
});

describe("properties, licence and certificates", () => {
  it("validates a property with the design's messages", async () => {
    const a = await signup();
    const r = await call("/properties", as(a, { body: { nation: "scotland", council: "Not A Council", max_guests: 0 } }));
    expect(r.status).toBe(400);
    expect(r.data.errors).toEqual({
      name: "Enter a name for this property.",
      address1: "Enter the first line of the address.",
      postcode: "Enter the postcode.",
      council: "Choose the council that issues your licence.",
      max_guests: "Enter a whole number from 1 to 99.",
      let_type: "Choose the type of short-term let.",
    });
  });
  it("creates a Scottish property with a verified council card and a submit-before line", async () => {
    const a = await signup();
    const id = await addProperty(a);
    const p = (await call(`/properties/${id}`, { cookie: a.cookie })).data;
    expect(p.property).toMatchObject({ postcode: "ZZ1 1ZZ", where: "Scotland · Highland Council", let_type_label: "Secondary letting" });
    expect(p.council_card).toMatchObject({ state: "verified", heading: "Highland Council: renewal rules", badge: "Checked on 4 Dec 2026", renewal_url: "http://self.highland.gov.uk/service/Short_term_lets" });
    expect(p.council_card.quotes).toHaveLength(5);
    expect(p.council_card.quotes[4].fees).toBe(true);
    expect(p.council_card.submit_before.text).toMatch(/^As long as you submit a renewal application before your licence expiry date/);
    expect(p.licence).toBeNull();
    expect(p.certificates.map((c: any) => c.status.key)).toEqual(["none", "none", "none", "none", "none"]);
    expect(p.certificates.map((c: any) => new URL(c.guidance.url).hostname)).toEqual(["www.hse.gov.uk", "www.gov.scot", "www.gov.scot", "www.gov.scot", "www.gov.scot"]);
  });
  it("shows 'Check with your council' for unverified councils and Glasgow, and no card for England", async () => {
    const a = await signup();
    const stirling = (await call(`/properties/${await addProperty(a, HARBOUR)}`, { cookie: a.cookie })).data.council_card;
    expect(stirling).toEqual({ state: "check", council: "Stirling Council", heading: "Check with your council", badge: "Rules not checked yet", licensing_url: expect.stringMatching(/^https:\/\/www\.stirling\.gov\.uk\//) });
    const glasgow = (await call(`/properties/${await addProperty(a, { ...HARBOUR, council: "Glasgow City Council" })}`, { cookie: a.cookie })).data.council_card;
    expect(glasgow.state).toBe("check");
    expect(JSON.stringify(glasgow)).not.toMatch(/403|block/i);
    const dundee = (await call(`/properties/${await addProperty(a, { ...HARBOUR, council: "Dundee City Council" })}`, { cookie: a.cookie })).data.council_card;
    expect([dundee.state, dundee.submit_before]).toEqual(["verified", null]);
    const mill = (await call(`/properties/${await addProperty(a, MILL)}`, { cookie: a.cookie })).data;
    expect(mill.council_card).toBeNull();
    expect(mill.property.let_type).toBeNull();
    expect(new URL(mill.certificates[1].guidance.url).hostname).toBe("www.gov.uk");
    expect((await call(`/properties/${mill.property.id}/licence`, as(a, { method: "PUT", body: { status: "licensed", licence_number: "X", expiry_date: "2027-01-01" } }))).status).toBe(409);
  });
  it("saves a licence exactly as typed, never working out an expiry", async () => {
    const a = await signup();
    const id = await addProperty(a);
    const bad = await call(`/properties/${id}/licence`, as(a, { method: "PUT", body: { status: "renewal" } }));
    expect(bad.data.errors).toEqual({
      licence_number: "Enter the licence number as printed on your licence.",
      expiry_date: "Enter the expiry date printed on your licence.",
      renewal_submitted_on: "Enter the date you submitted the renewal.",
    });
    const r = await call(`/properties/${id}/licence`, as(a, { method: "PUT", body: { status: "licensed", licence_number: "SAMPLE-0001", issue_date: "2024-01-19" } }));
    expect(r.data.errors.expiry_date).toBeDefined(); // an issue date alone never produces an expiry
    const ok = (await call(`/properties/${id}/licence`, as(a, { method: "PUT", body: { status: "renewal", licence_number: "SAMPLE-0001", issue_date: "2024-01-19", expiry_date: "2027-01-18", renewal_submitted_on: "2026-11-28" } }))).data;
    expect(ok.licence).toMatchObject({ status_label: "Renewal submitted", expiry_label: "18 Jan 2027", submitted_label: "28 Nov 2026", expiry_status: { key: "soon", detail: "45 days left" } });
    const ex = (await call(`/properties/${id}/licence`, as(a, { method: "PUT", body: { status: "exemption" } }))).data;
    expect(ex.licence).toMatchObject({ status: "exemption", expiry_date: null, licence_number: null, expiry_status: { key: "none" } });
  });
  it("saves, clears and validates certificate dates and notes", async () => {
    const a = await signup();
    const id = await addProperty(a, MILL);
    expect((await call(`/properties/${id}/certificates/gas`, as(a, { method: "PUT", body: { date: "2027-02-10", note: "x".repeat(141) } }))).data.errors.note).toBe("Keep the note to 140 characters or fewer.");
    const saved = (await call(`/properties/${id}/certificates/gas`, as(a, { method: "PUT", body: { date: "2027-02-10", note: "Engineer booked" } }))).data;
    expect(saved.message).toBe("Gas safety certificate date saved.");
    expect(saved.certificates[0]).toMatchObject({ date: "2027-02-10", date_label: "10 Feb 2027", status: { key: "soon", detail: "68 days left" } });
    const cleared = (await call(`/properties/${id}/certificates/gas`, as(a, { method: "DELETE" }))).data;
    expect([cleared.message, cleared.certificates[0].date]).toEqual(["Gas safety certificate date cleared.", null]);
    expect((await call(`/properties/${id}/certificates/boiler`, as(a, { method: "PUT", body: { date: "2027-01-01" } }))).status).toBe(404);
  });
  it("drops the licence when a property moves from Scotland to England", async () => {
    const a = await signup();
    const id = await addProperty(a);
    await call(`/properties/${id}/licence`, as(a, { method: "PUT", body: { status: "licensed", licence_number: "S-1", expiry_date: "2027-01-18" } }));
    const moved = (await call(`/properties/${id}`, as(a, { method: "PUT", body: MILL }))).data;
    expect([moved.property.nation, moved.licence]).toEqual(["england", null]);
  });
});

describe("delete property", () => {
  it("deletes the property with its licence and certificates, and only for its owner", async () => {
    const a = await signup();
    const keep = await addProperty(a, HARBOUR);
    const id = await addProperty(a);
    await call(`/properties/${id}/licence`, as(a, { method: "PUT", body: { status: "licensed", licence_number: "S-1", expiry_date: "2027-01-18" } }));
    await call(`/properties/${id}/certificates/gas`, as(a, { method: "PUT", body: { date: "2027-02-10" } }));
    const r = await call(`/properties/${id}`, as(a, { method: "DELETE" }));
    expect(r.data).toEqual({ ok: true, deleted: { id, name: "Heather Cottage" } });
    expect((await call(`/properties/${id}`, { cookie: a.cookie })).status).toBe(404);
    expect((await call(`/properties/${id}`, as(a, { method: "DELETE" }))).status).toBe(404);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM licences").get()).toEqual({ n: 0 });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM certificates").get()).toEqual({ n: 0 });
    expect((await call("/dashboard", { cookie: a.cookie })).data.properties.map((p: any) => p.id)).toEqual([keep]);
  });
});

describe("dashboard, register and exports", () => {
  async function seeded() {
    const a = await signup();
    const heather = await addProperty(a);
    await call(`/properties/${heather}/licence`, as(a, { method: "PUT", body: { status: "licensed", licence_number: "SAMPLE-0001", expiry_date: "2027-01-18" } }));
    await call(`/properties/${heather}/certificates/gas`, as(a, { method: "PUT", body: { date: "2027-02-10", note: "Engineer booked" } }));
    const harbour = await addProperty(a, HARBOUR);
    await call(`/properties/${harbour}/licence`, as(a, { method: "PUT", body: { status: "licensed", licence_number: "SAMPLE-0002", expiry_date: "2028-09-29" } }));
    const mill = await addProperty(a, MILL);
    await call(`/properties/${mill}/certificates/gas`, as(a, { method: "PUT", body: { date: "2026-11-20" } }));
    await addProperty(a, { ...MILL, name: "Aspen Barn" });
    return a;
  }
  it("sorts by next date, counts what is due in 90 days, and summarises", async () => {
    const a = await seeded();
    const d = (await call("/dashboard", { cookie: a.cookie })).data;
    expect(d.properties.map((p: any) => p.name)).toEqual(["Mill House", "Heather Cottage", "Harbour Flat", "Aspen Barn"]);
    expect(d.counts).toEqual({ total: 4, due: 2, dates: 4 });
    expect(d.summary).toBe("2 of 4 properties have a date passed or due in the next 90 days.");
    expect(d.properties[0].next).toMatchObject({ what: "Gas safety certificate", date_label: "20 Nov 2026", status: { key: "passed", badge: "Date passed", detail: "Passed 14 days ago" } });
    expect(d.properties[1].next).toMatchObject({ what: "Licence", status: { detail: "45 days left" } });
    expect(d.properties[3]).toMatchObject({ next: null, due: false });
    expect(d.register).toEqual({ url: "https://www.gov.uk/guidance/letting-out-a-self-catering-holiday-home-in-england-rules-and-regulations", checked: "4 Dec 2026" });
    expect(d.export_names).toEqual({ ics: "plainlab-short-lets-2026-12-04.ics", csv: "plainlab-short-lets-2026-12-04.csv" });
  });
  it("shows the register changelog and stores the alerts flag only", async () => {
    const a = await signup();
    const r = (await call("/register", { cookie: a.cookie })).data;
    expect(r.alerts).toBe(false);
    expect(r.updates).toHaveLength(1);
    expect(r.updates[0]).toMatchObject({ noted_label: "4 Dec 2026", page_updated_label: "2 Oct 2026", checked_label: "4 Dec 2026" });
    expect((await call("/register/alerts", as(a, { method: "PUT", body: { on: "yes" } }))).status).toBe(400);
    expect((await call("/register/alerts", as(a, { method: "PUT", body: { on: true } }))).data.alerts).toBe(true);
    expect((await call("/register", { cookie: a.cookie })).data.alerts).toBe(true);
    expect(db.raw.prepare("SELECT register_alerts FROM users").get()).toEqual({ register_alerts: 1 });
  });
  it("downloads an .ics and a CSV of every date, as attachments", async () => {
    const a = await seeded();
    const ics = await call("/export.ics", { cookie: a.cookie });
    expect(ics.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(ics.headers.get("content-disposition")).toBe('attachment; filename="plainlab-short-lets-2026-12-04.ics"');
    expect(ics.text.match(/BEGIN:VEVENT/g)).toHaveLength(4);
    expect(ics.text).toContain("SUMMARY:Heather Cottage: Licence date\r\n");
    const csv = await call("/export.csv", { cookie: a.cookie });
    expect(csv.headers.get("content-disposition")).toBe('attachment; filename="plainlab-short-lets-2026-12-04.csv"');
    expect([ics.headers.get("x-robots-tag"), csv.headers.get("x-robots-tag")]).toEqual(["noindex", "noindex"]);
    const lines = csv.text.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines).toHaveLength(5);
    expect(lines[1]).toBe("Mill House,England,,Gas safety certificate,2026-11-20,-14,Date passed,");
    expect(lines[3]).toBe("Heather Cottage,Scotland,Highland Council,Gas safety certificate,2027-02-10,68,Due in 90 days,Engineer booked");
    expect((await call("/export.csv")).status).toBe(401);
  });
  it("lists the 32 councils signed out, with which ones we've checked", async () => {
    const m = (await call("/meta")).data;
    expect(m.councils).toHaveLength(32);
    expect(m.councils.filter((c: any) => c.verified)).toHaveLength(5);
  });
});
