import { beforeEach, describe, expect, it } from "vitest";
import { handleApi, type Env } from "../src/rra/api";
import { EMAIL_FAILURE_LIMIT, SESSION_TTL_MS } from "../src/rra/auth";
import { createD1 } from "./d1-sqlite.mjs";

const BASE = "https://app.plainlab.dev";
const NOW = Date.parse("2027-02-20T10:00:00Z");
let env: Env;
let db: ReturnType<typeof createD1>;

beforeEach(() => {
  db = createD1("apps/app/migrations/rra");
  env = { RRA_DB: db, ALLOWED_ORIGINS: "" };
});

interface Opts { method?: string; body?: unknown; csv?: string; cookie?: string; csrf?: string; origin?: string | null; ip?: string; now?: number }
async function call(path: string, o: Opts = {}) {
  const headers: Record<string, string> = { "cf-connecting-ip": o.ip ?? "203.0.113.1" };
  if (o.origin !== null) headers.origin = o.origin ?? BASE;
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf) headers["x-csrf-token"] = o.csrf;
  let body: string | undefined;
  if (o.csv !== undefined) { headers["content-type"] = "text/csv"; body = o.csv; }
  else if (o.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(o.body); }
  const res = await handleApi(new Request(BASE + "/rra/api" + path, { method: o.method ?? (body ? "POST" : "GET"), headers, body }), env, o.now ?? NOW);
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, headers: res.headers, text };
}

async function signup(email = "owner@acme.co.uk", agency = "Acme Lettings", ip?: string) {
  const r = await call("/signup", { body: { agency_name: agency, email, password: "a long password" }, ip });
  expect(r.status).toBe(201);
  const cookie = r.headers.get("set-cookie")!.split(";")[0];
  return { cookie, csrf: r.data.csrf as string };
}
type Auth = Awaited<ReturnType<typeof signup>>;
const as = (a: Auth, o: Opts = {}): Opts => ({ cookie: a.cookie, csrf: a.csrf, ...o });

describe("accounts", () => {
  it("signs up with a Secure, HttpOnly, SameSite=Lax host-only session cookie and stores only a hash", async () => {
    const r = await call("/signup", { body: { agency_name: "Acme Lettings", email: "Owner@Acme.co.uk", password: "a long password" } });
    expect(r.status).toBe(201);
    const c = r.headers.get("set-cookie")!;
    expect(c).toMatch(/^__Host-rra_sid=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=1209600; HttpOnly; Secure; SameSite=Lax$/);
    expect(r.data).toMatchObject({ ok: true, user: { email: "owner@acme.co.uk" }, agency: { name: "Acme Lettings" } });
    const token = c.split(";")[0].split("=")[1];
    const stored = db.raw.prepare("SELECT token_hash FROM sessions").all() as { token_hash: string }[];
    expect(stored).toHaveLength(1);
    expect(stored[0].token_hash).not.toBe(token);
    const user = db.raw.prepare("SELECT password_hash FROM users").get() as { password_hash: string };
    expect(user.password_hash).toMatch(/^pbkdf2-sha256\$100000\$/);
  });
  it("validates sign-up and refuses a second account for the same email", async () => {
    const bad = await call("/signup", { body: { agency_name: "A", email: "x", password: "short" } });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.data.errors).sort()).toEqual(["agency_name", "email", "password"]);
    await signup();
    expect((await call("/signup", { body: { agency_name: "Other", email: "owner@acme.co.uk", password: "a long password" } })).status).toBe(409);
  });
  it("signs in, reports the session, and signs out", async () => {
    await signup();
    expect((await call("/signin", { body: { email: "owner@acme.co.uk", password: "wrong password" } })).status).toBe(401);
    const r = await call("/signin", { body: { email: "OWNER@acme.co.uk", password: "a long password" } });
    expect(r.status).toBe(200);
    const a = { cookie: r.headers.get("set-cookie")!.split(";")[0], csrf: r.data.csrf };
    const s = await call("/session", { cookie: a.cookie });
    expect(s.data).toMatchObject({ signed_in: true, csrf: a.csrf, agency: { name: "Acme Lettings" } });
    const out = await call("/signout", as(a, { method: "POST" }));
    expect(out.headers.get("set-cookie")).toMatch(/Max-Age=0/);
    expect((await call("/session", { cookie: a.cookie })).data.signed_in).toBe(false);
    expect((await call("/landlords", { cookie: a.cookie })).status).toBe(401);
  });
  it("gives unknown emails and wrong passwords the same answer", async () => {
    await signup();
    const a = await call("/signin", { body: { email: "nobody@acme.co.uk", password: "a long password" } });
    const b = await call("/signin", { body: { email: "owner@acme.co.uk", password: "not the password" } });
    expect([a.status, a.data]).toEqual([b.status, b.data]);
  });
  it("rate-limits sign-in per email after repeated failures, even with the right password", async () => {
    await signup();
    for (let i = 0; i < EMAIL_FAILURE_LIMIT; i++)
      expect((await call("/signin", { body: { email: "owner@acme.co.uk", password: "nope nope nope" }, ip: `198.51.100.${i}` })).status).toBe(401);
    expect((await call("/signin", { body: { email: "owner@acme.co.uk", password: "a long password" } })).status).toBe(429);
    // 15 minutes later it works again.
    expect((await call("/signin", { body: { email: "owner@acme.co.uk", password: "a long password" }, now: NOW + 15 * 60_000 + 1 })).status).toBe(200);
  });
  it("rate-limits sign-ups per IP", async () => {
    for (let i = 0; i < 5; i++) await signup(`u${i}@acme.co.uk`, `Agency ${i}`, "192.0.2.9");
    expect((await call("/signup", { body: { agency_name: "Six", email: "u6@acme.co.uk", password: "a long password" }, ip: "192.0.2.9" })).status).toBe(429);
  });
  it("expires sessions after 14 days", async () => {
    const a = await signup();
    expect((await call("/landlords", { cookie: a.cookie, now: NOW + SESSION_TTL_MS - 1 })).status).toBe(200);
    expect((await call("/landlords", { cookie: a.cookie, now: NOW + SESSION_TTL_MS + 1 })).status).toBe(401);
  });
});

describe("CSRF and origin", () => {
  it("rejects state changes from another origin or without an origin", async () => {
    const a = await signup();
    expect((await call("/landlords", as(a, { body: { name: "Sam", email: "s@x.co.uk" }, origin: "https://evil.example" }))).status).toBe(403);
    expect((await call("/landlords", as(a, { body: { name: "Sam", email: "s@x.co.uk" }, origin: null }))).status).toBe(403);
    expect((await call("/signin", { body: { email: "owner@acme.co.uk", password: "a long password" }, origin: "https://evil.example" })).status).toBe(403);
  });
  it("requires the session's CSRF token on state changes", async () => {
    const a = await signup();
    const noToken = await call("/landlords", { cookie: a.cookie, body: { name: "Sam", email: "s@x.co.uk" } });
    expect([noToken.status, noToken.data.error]).toEqual([403, "csrf"]);
    expect((await call("/landlords", as(a, { csrf: "x".repeat(43), body: { name: "Sam", email: "s@x.co.uk" } }))).status).toBe(403);
    expect((await call("/landlords", as(a, { body: { name: "Sam", email: "s@x.co.uk" } }))).status).toBe(201);
  });
  it("accepts only JSON bodies", async () => {
    const a = await signup();
    const r = await handleApi(new Request(BASE + "/rra/api/landlords", { method: "POST", headers: { origin: BASE, cookie: a.cookie, "x-csrf-token": a.csrf, "content-type": "application/x-www-form-urlencoded" }, body: "name=Sam" }), env, NOW);
    expect(r.status).toBe(415);
  });
});

describe("landlords and properties", () => {
  it("creates, reads, updates and deletes, with validation", async () => {
    const a = await signup();
    const bad = await call("/landlords", as(a, { body: { name: "", email: "x", landlord_number: "L-1" } }));
    expect(bad.status).toBe(400);
    const l = (await call("/landlords", as(a, { body: { name: "Sam Patel", email: "sam@x.co.uk", landlord_number: "l-1234-5678" } }))).data.landlord;
    expect(l).toMatchObject({ name: "Sam Patel", landlord_number: "L-1234-5678" });
    expect((await call("/landlords", as(a, { body: { name: "Sam", email: "SAM@x.co.uk" } }))).status).toBe(409);

    const p = await call("/properties", as(a, { body: { landlord_id: l.id, address: "1 A Road", postcode: "cv12ab", council: "Coventry", let_status: "let" } }));
    expect(p.status).toBe(201);
    expect(p.data.property).toMatchObject({ council: "Coventry City Council", region: "West Midlands", postcode: "CV1 2AB", status: "not_started", landlord_name: "Sam Patel" });
    const id = p.data.property.id;

    const upd = await call(`/properties/${id}`, as(a, { method: "PATCH", body: { council: "Camden", notes: "Keys at office" } }));
    expect(upd.data.property).toMatchObject({ region: "London", notes: "Keys at office", address: "1 A Road" });
    expect((await call(`/landlords/${l.id}`, as(a, { method: "DELETE" }))).status).toBe(409);
    expect((await call(`/landlords/${l.id}`, { cookie: a.cookie })).data.properties).toHaveLength(1);
    expect((await call(`/properties/${id}`, as(a, { method: "DELETE" }))).status).toBe(200);
    expect((await call(`/landlords/${l.id}`, as(a, { method: "DELETE" }))).status).toBe(200);
  });
  it("moves a property through the statuses and records each change", async () => {
    const a = await signup();
    const l = (await call("/landlords", as(a, { body: { name: "Sam", email: "sam@x.co.uk" } }))).data.landlord;
    const id = (await call("/properties", as(a, { body: { landlord_id: l.id, address: "1 A Road", postcode: "B1 1AA", council: "Birmingham" } }))).data.property.id;
    const st = (body: unknown) => call(`/properties/${id}/status`, as(a, { body }));
    expect((await st({ status: "landlord_registered" })).status).toBe(200);
    expect((await st({ status: "property_registered" })).status).toBe(400);
    expect((await st({ status: "property_registered", registered_on: "2027-02-01", property_number: "p-1111-2222", note: "Paid by landlord" })).data.property).toMatchObject({
      status: "property_registered", registered_on: "2027-02-01", property_number: "P-1111-2222", notes: "Paid by landlord",
    });
    expect((await st({ status: "record_complete", record_completed_on: "2027-02-10" })).data.property).toMatchObject({ status: "record_complete", registered_on: "2027-02-01", record_completed_on: "2027-02-10" });
    expect((await st({ status: "record_complete", record_completed_on: "2027-03-01" })).status).toBe(400); // future
    const back = await st({ status: "agent_link_received" });
    expect(back.data.property).toMatchObject({ registered_on: null, record_completed_on: null, property_number: null });
    const h = (await call(`/properties/${id}/history`, { cookie: a.cookie })).data.history.map((x: any) => x.to_status);
    expect(h).toEqual(["not_started", "landlord_registered", "property_registered", "record_complete", "agent_link_received"]);
  });
});

describe("agency scoping", () => {
  it("never shows or changes another agency's landlords or properties", async () => {
    const a = await signup("a@acme.co.uk", "Acme");
    const b = await signup("b@beta.co.uk", "Beta");
    const l = (await call("/landlords", as(a, { body: { name: "Sam", email: "sam@x.co.uk" } }))).data.landlord;
    const p = (await call("/properties", as(a, { body: { landlord_id: l.id, address: "1 A Road", postcode: "B1 1AA", council: "Birmingham" } }))).data.property;

    expect((await call("/landlords", { cookie: b.cookie })).data.landlords).toEqual([]);
    expect((await call("/properties", { cookie: b.cookie })).data.properties).toEqual([]);
    expect((await call("/board", { cookie: b.cookie })).data.rows).toEqual([]);
    expect((await call(`/landlords/${l.id}`, { cookie: b.cookie })).status).toBe(404);
    expect((await call(`/properties/${p.id}`, { cookie: b.cookie })).status).toBe(404);
    expect((await call(`/properties/${p.id}/history`, { cookie: b.cookie })).status).toBe(404);
    expect((await call(`/landlords/${l.id}`, as(b, { method: "PATCH", body: { name: "Hacked" } }))).status).toBe(404);
    expect((await call(`/properties/${p.id}`, as(b, { method: "PATCH", body: { notes: "x" } }))).status).toBe(404);
    expect((await call(`/properties/${p.id}/status`, as(b, { body: { status: "landlord_registered" } }))).status).toBe(404);
    expect((await call(`/properties/${p.id}`, as(b, { method: "DELETE" }))).status).toBe(404);
    expect((await call(`/landlords/${l.id}`, as(b, { method: "DELETE" }))).status).toBe(404);
    // B can't attach a property to A's landlord, nor move its own property to A's landlord.
    expect((await call("/properties", as(b, { body: { landlord_id: l.id, address: "2 B Road", postcode: "B1 1AA", council: "Birmingham" } }))).data.errors).toHaveProperty("landlord_id");
    // A's data is untouched.
    expect((await call(`/properties/${p.id}`, { cookie: a.cookie })).data.property).toMatchObject({ status: "not_started", notes: null, landlord_name: "Sam" });
    // Both agencies may track a landlord with the same email.
    expect((await call("/landlords", as(b, { body: { name: "Sam", email: "sam@x.co.uk" } }))).status).toBe(201);
  });
});

describe("board, chase list, CSV", () => {
  async function seeded() {
    const a = await signup();
    const r = await call("/import", as(a, { csv: [
      "landlord_name,landlord_email,address,postcode,council,let_status,status,registered_on",
      "Sam Patel,sam@x.co.uk,1 A Road,B1 1AA,Birmingham,let,not_started,",
      "Sam Patel,sam@x.co.uk,2 A Road,B1 1AB,Birmingham,let,property_registered,2027-01-15",
      "Jo Lee,jo@x.co.uk,3 C Road,NW1 1AA,Camden,let,,",
    ].join("\n") }));
    expect(r.data).toMatchObject({ ok: true, landlords: 2, properties: 3 });
    return a;
  }
  it("returns board rows with computed dates, fee totals and sources", async () => {
    const a = await seeded();
    const r = await call("/board", { cookie: a.cookie });
    expect(r.data.as_of).toBe("2027-02-20");
    expect(r.data.rows.map((x: any) => [x.address, x.window_days_left, x.clock, x.renewal_date])).toEqual([
      ["1 A Road", 22, "none", "2028-01-15"],
      ["2 A Road", 22, "overdue", "2028-01-15"],
      ["3 C Road", 236, "none", null],
    ]);
    expect(r.data.totals.properties).toBe(3);
    expect(r.data.fee_label).toBe("Estimate, from GOV.UK's formula");
    expect((await call("/board?region=London", { cookie: a.cookie })).data.rows).toHaveLength(1);
    expect((await call("/board?overdue28=1", { cookie: a.cookie })).data.rows.map((x: any) => x.address)).toEqual(["2 A Road"]);
    expect((await call("/board?due30=1&sort=address&dir=desc", { cookie: a.cookie })).data.rows.map((x: any) => x.address)).toEqual(["1 A Road"]);
    expect((await call("/board?as_of=2027-13-01", { cookie: a.cookie })).status).toBe(400);
    expect((await call("/board?sort=password_hash", { cookie: a.cookie })).status).toBe(400);
  });
  it("lists chase rows with messages", async () => {
    const a = await seeded();
    const r = await call("/chase", { cookie: a.cookie });
    expect(r.data.rows.map((x: any) => [x.address, x.chase])).toEqual([["2 A Road", ["record_due"]], ["1 A Road", ["window_closing"]]]);
    expect(r.data.rows[1].message).toContain("Acme Lettings");
  });
  it("exports the board as CSV and serves the import template", async () => {
    const a = await seeded();
    const r = await call("/export.csv?region=West%20Midlands", { cookie: a.cookie });
    expect(r.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(r.headers.get("content-disposition")).toBe('attachment; filename="rra-board-2027-02-20.csv"');
    expect(r.text.split("\r\n").filter(Boolean)).toHaveLength(3);
    expect((await call("/import/template.csv", { cookie: a.cookie })).text.startsWith("landlord_name,landlord_email,")).toBe(true);
  });
  it("imports all-or-nothing, returns row errors, supports dry runs and reuses existing landlords", async () => {
    const a = await seeded();
    const bad = await call("/import", as(a, { csv: "landlord_name,landlord_email,address,postcode,council\nKim,kim@x.co.uk,9 Z Road,B1 1AA,Birmingham\nBad,bad,8 Y Road,ZZ,Nowhere" }));
    expect(bad.status).toBe(400);
    expect(bad.data.errors.map((e: any) => [e.row, e.column])).toEqual([[3, "landlord_email"], [3, "postcode"], [3, "council"]]);
    expect((await call("/properties", { cookie: a.cookie })).data.properties).toHaveLength(3);

    const dry = await call("/import?dry_run=1", as(a, { csv: "landlord_name,landlord_email,address,postcode,council\nSam Patel,sam@x.co.uk,4 A Road,B1 1AA,Birmingham" }));
    expect(dry.data).toMatchObject({ dry_run: true, properties: 1 });
    expect((await call("/properties", { cookie: a.cookie })).data.properties).toHaveLength(3);

    await call("/import", as(a, { csv: "landlord_name,landlord_email,address,postcode,council\nSam Patel,sam@x.co.uk,4 A Road,B1 1AA,Birmingham" }));
    const landlords = (await call("/landlords", { cookie: a.cookie })).data.landlords;
    expect(landlords.map((l: any) => [l.email, l.property_count])).toEqual([["jo@x.co.uk", 1], ["sam@x.co.uk", 3]]);
  });
  it("rolls back the whole import if the database rejects a row", async () => {
    const a = await seeded();
    db.raw.prepare("CREATE TRIGGER no_z BEFORE INSERT ON properties WHEN NEW.address = 'Z' BEGIN SELECT RAISE(ABORT, 'nope'); END").all();
    const r = await call("/import", as(a, { csv: "landlord_name,landlord_email,address,postcode,council\nNew,new@x.co.uk,Y,B1 1AA,Birmingham\nNew,new@x.co.uk,Z,B1 1AB,Birmingham" }));
    expect(r.status).toBe(500);
    expect((await call("/properties", { cookie: a.cookie })).data.properties).toHaveLength(3);
    expect((await call("/landlords", { cookie: a.cookie })).data.landlords).toHaveLength(2);
  });
});

describe("routing", () => {
  it("answers unknown paths with 404, wrong methods with 405 and serves public metadata", async () => {
    const a = await signup();
    expect((await call("/nope", { cookie: a.cookie })).status).toBe(404);
    expect((await call("/board", as(a, { method: "DELETE" }))).status).toBe(405);
    const m = await call("/meta");
    expect(m.data.regions).toHaveLength(9);
    expect(m.data.councils).toHaveLength(154);
    expect(m.data.note).toMatch(/Never enter GOV.UK passwords/);
  });
});
