import { beforeEach, describe, expect, it } from "vitest";
import { handleApi, type Env } from "../src/short-lets/api";
import { SESSION_TTL_MS } from "../src/accounts/session";
import { accountsDb, signIn } from "./accounts-helper";
import { createD1 } from "./d1-sqlite.mjs";

const BASE = "https://app.plainlab.dev";
const NOW = Date.parse("2026-12-04T10:00:00Z");
let env: Env;
let db: ReturnType<typeof createD1>;
let accounts: ReturnType<typeof createD1>;

beforeEach(() => {
  db = createD1("apps/app/migrations/short-lets");
  accounts = accountsDb();
  env = { SHORTLETS_DB: db, ACCOUNTS_DB: accounts, ALLOWED_ORIGINS: "" };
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

/** Signs in to the PlainLab account and presses Start for Short-lets. */
async function signup(email = "host@example.com") {
  const a = await signIn(accounts, email, NOW);
  const r = await call("/start", { cookie: a.cookie, csrf: a.csrf, body: { terms: true } });
  expect(r.status).toBe(201);
  return { cookie: a.cookie, csrf: a.csrf };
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

describe("starting the app with a PlainLab account", () => {
  it("is signed out without the account cookie", async () => {
    expect((await call("/session")).data).toMatchObject({ signed_in: false });
    expect((await call("/dashboard")).status).toBe(401);
  });
  it("starts once, with the terms ticked and CSRF, keyed by the account id", async () => {
    const a = await signIn(accounts, "Host@Example.com", NOW, "Sam Taylor");
    expect((await call("/session", { cookie: a.cookie })).data).toMatchObject({ signed_in: true, started: false, csrf: a.csrf, user: { email: "host@example.com", name: "Sam Taylor" } });
    expect((await call("/dashboard", { cookie: a.cookie })).status).toBe(409);
    expect((await call("/start", { cookie: a.cookie, body: { terms: true } })).status).toBe(403);
    expect((await call("/start", { cookie: a.cookie, csrf: a.csrf, body: {} })).data.errors.terms).toMatch(/Tick the box/);
    expect((await call("/start", { cookie: a.cookie, csrf: a.csrf, body: { terms: true } })).status).toBe(201);
    expect((await call("/start", { cookie: a.cookie, csrf: a.csrf, body: { terms: true } })).status).toBe(200);
    expect(db.raw.prepare("SELECT id, email, trial_started_on FROM users").all()).toEqual([{ id: a.userId, email: "host@example.com", trial_started_on: "2026-12-04" }]);
    expect((await call("/dashboard", { cookie: a.cookie })).status).toBe(200);
  });
  it("expires sessions after 14 days", async () => {
    const a = await signup();
    expect((await call("/dashboard", { cookie: a.cookie, now: NOW + SESSION_TTL_MS - 1 })).status).toBe(200);
    expect((await call("/dashboard", { cookie: a.cookie, now: NOW + SESSION_TTL_MS + 1 })).status).toBe(401);
  });
  it("doesn't accept the old per-app cookies", async () => {
    const a = await signup();
    expect((await call("/dashboard", { cookie: a.cookie.replace("__Host-plainlab_sid", "__Host-sl_sid") })).status).toBe(401);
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
