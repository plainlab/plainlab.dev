import { beforeEach, describe, expect, it } from "vitest";
import { handleApi, SIGNUP_REFUSED, testToday, type Env } from "../src/rra/api";
import { SESSION_TTL_MS } from "../src/rra/auth";
import { IP_FAILURE_LIMIT, PAIR_FAILURE_LIMIT } from "../src/shared/lockout";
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
  const r = await call("/signup", { body: { agency_name: agency, email, password: "a long password", terms: true }, ip });
  expect(r.status).toBe(201);
  const cookie = r.headers.get("set-cookie")!.split(";")[0];
  return { cookie, csrf: r.data.csrf as string };
}
type Auth = Awaited<ReturnType<typeof signup>>;
const as = (a: Auth, o: Opts = {}): Opts => ({ cookie: a.cookie, csrf: a.csrf, ...o });

describe("accounts", () => {
  it("signs up with a Secure, HttpOnly, SameSite=Lax host-only session cookie and stores only a hash", async () => {
    const r = await call("/signup", { body: { agency_name: "Acme Lettings", email: "Owner@Acme.co.uk", password: "a long password", terms: true } });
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
    const bad = await call("/signup", { body: { agency_name: " ", email: "x", password: "short" } });
    expect(bad.status).toBe(400);
    expect(bad.data.errors).toEqual({
      agency_name: "Enter your agency name.",
      email: "Enter an email address like name@example.com.",
      password: "Password must be at least 10 characters.",
      terms: "Tick the box to agree to the terms and privacy notice.",
    });
    await signup();
    const taken = await call("/signup", { body: { agency_name: "Other", email: "owner@acme.co.uk", password: "a long password", terms: true } });
    // The same generic answer as short-lets: it doesn't say whether the email has an account (QA F2).
    expect([taken.status, taken.data.error, taken.data.errors.email]).toEqual([409, "signup_refused", SIGNUP_REFUSED]);
    expect(SIGNUP_REFUSED).not.toMatch(/already (exists|registered|in use|uses)|is registered|taken/i);
    expect(taken.headers.get("set-cookie")).toBeNull();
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
  it("rate-limits sign-in per (email, address) pair, not per email alone", async () => {
    await signup();
    for (let i = 0; i < PAIR_FAILURE_LIMIT; i++)
      expect((await call("/signin", { body: { email: "owner@acme.co.uk", password: "nope nope nope" }, ip: "198.51.100.7" })).status).toBe(401);
    // That pair is locked, even with the right password...
    expect((await call("/signin", { body: { email: "owner@acme.co.uk", password: "a long password" }, ip: "198.51.100.7" })).status).toBe(429);
    // ...but the owner on another network still signs in: a stranger can't lock an account by its email.
    expect((await call("/signin", { body: { email: "owner@acme.co.uk", password: "a long password" }, ip: "203.0.113.50" })).status).toBe(200);
    // 15 minutes later the locked pair works again.
    expect((await call("/signin", { body: { email: "owner@acme.co.uk", password: "a long password" }, ip: "198.51.100.7", now: NOW + 15 * 60_000 + 1 })).status).toBe(200);
  });
  it("holds the pair limit under a burst of 30 from one address, and the owner signs in from another (QA M-1)", async () => {
    await signup();
    const burst = await Promise.all(
      Array.from({ length: 30 }, (_, i) => call("/signin", { body: { email: "owner@acme.co.uk", password: `wrong password ${i}` }, ip: "198.51.100.9" })),
    );
    const counts = burst.reduce<Record<number, number>>((m, r) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {});
    expect(counts).toEqual({ 401: 5, 429: 25 });
    expect(PAIR_FAILURE_LIMIT).toBe(5);
    expect((await call("/signin", { body: { email: "owner@acme.co.uk", password: "a long password" }, ip: "198.51.100.9" })).status).toBe(429);
    expect((await call("/signin", { body: { email: "owner@acme.co.uk", password: "a long password" }, ip: "198.51.100.10" })).status).toBe(200);
  });
  it("a right password clears that pair's failures", async () => {
    await signup();
    for (let i = 0; i < PAIR_FAILURE_LIMIT - 1; i++) await call("/signin", { body: { email: "owner@acme.co.uk", password: "nope nope nope" } });
    expect((await call("/signin", { body: { email: "owner@acme.co.uk", password: "a long password" } })).status).toBe(200);
    for (let i = 0; i < PAIR_FAILURE_LIMIT - 1; i++)
      expect((await call("/signin", { body: { email: "owner@acme.co.uk", password: "nope nope nope" } })).status).toBe(401);
  });
  it("holds the per-IP limit under a burst, and a success gives its slots back", async () => {
    for (let i = 0; i < 3; i++) await signup(`u${i}@acme.co.uk`, `Agency ${i}`, `192.0.2.${i}`);
    // Successful sign-ins don't count against the IP.
    for (let i = 0; i < IP_FAILURE_LIMIT + 2; i++)
      expect((await call("/signin", { body: { email: "u0@acme.co.uk", password: "a long password" }, ip: "198.51.100.200" })).status).toBe(200);
    const burst = await Promise.all(
      Array.from({ length: 40 }, (_, i) => call("/signin", { body: { email: `nobody${i}@acme.co.uk`, password: "wrong password" }, ip: "198.51.100.200" })),
    );
    expect(burst.filter((r) => r.status === 401)).toHaveLength(IP_FAILURE_LIMIT);
    expect(burst.filter((r) => r.status === 429)).toHaveLength(40 - IP_FAILURE_LIMIT);
    // A request blocked by the IP limit leaves no slot on the pair; another address is unaffected.
    expect((await call("/signin", { body: { email: "u1@acme.co.uk", password: "a long password" }, ip: "198.51.100.201" })).status).toBe(200);
  });
  it("holds the sign-up limit under a burst", async () => {
    const burst = await Promise.all(
      Array.from({ length: 12 }, (_, i) => call("/signup", { body: { agency_name: `A${i}`, email: `b${i}@acme.co.uk`, password: "a long password", terms: true }, ip: "192.0.2.50" })),
    );
    expect(burst.filter((r) => r.status === 201)).toHaveLength(5);
    expect(burst.filter((r) => r.status === 429)).toHaveLength(7);
  });
  it("rate-limits sign-ups per IP", async () => {
    for (let i = 0; i < 5; i++) await signup(`u${i}@acme.co.uk`, `Agency ${i}`, "192.0.2.9");
    expect((await call("/signup", { body: { agency_name: "Six", email: "u6@acme.co.uk", password: "a long password", terms: true }, ip: "192.0.2.9" })).status).toBe(429);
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
    const other = await call("/properties", as(a, { body: { landlord_id: l.id, address: "1  a road", postcode: "CV1 2AC", council: "Camden", let_status: "let" } }));
    expect(other.status).toBe(201);
    expect((await call("/properties", as(a, { body: { landlord_id: l.id, address: "1  A ROAD", postcode: "cv12ab", council: "Coventry", let_status: "let" } }))).data.errors).toEqual({
      address: "A property with this address and postcode is already on your board.",
    });
    expect((await call(`/properties/${id}`, as(a, { method: "DELETE" }))).status).toBe(200);
    expect((await call(`/properties/${other.data.property.id}`, as(a, { method: "DELETE" }))).status).toBe(200);
    expect((await call(`/landlords/${l.id}`, as(a, { method: "DELETE" }))).status).toBe(200);
  });
  it("moves a property through the statuses and records each change", async () => {
    const a = await signup();
    const l = (await call("/landlords", as(a, { body: { name: "Sam", email: "sam@x.co.uk" } }))).data.landlord;
    const id = (await call("/properties", as(a, { body: { landlord_id: l.id, address: "1 A Road", postcode: "B1 1AA", council: "Birmingham", let_status: "let" } }))).data.property.id;
    const st = (body: unknown) => call(`/properties/${id}/status`, as(a, { body }));
    expect((await st({ status: "landlord_registered" })).status).toBe(200);
    expect((await st({ status: "property_registered" })).status).toBe(400);
    const early = await st({ status: "property_registered", registered_on: "2026-12-01" }); // QA F5 repro
    expect(early.status).toBe(400);
    expect(early.data.errors).toEqual({ registered_on: "GOV.UK's register opens on 15 December 2026. Check the date." });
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
    const p = (await call("/properties", as(a, { body: { landlord_id: l.id, address: "1 A Road", postcode: "B1 1AA", council: "Birmingham", let_status: "let" } }))).data.property;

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
    expect((await call("/properties", as(b, { body: { landlord_id: l.id, address: "2 B Road", postcode: "B1 1AA", council: "Birmingham", let_status: "let" } }))).data.errors).toHaveProperty("landlord_id");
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
      "landlord_name,landlord_email,address,postcode,council,let_status",
      "Sam Patel,sam@x.co.uk,1 A Road,B1 1AA,Birmingham,let",
      "Sam Patel,sam@x.co.uk,2 A Road,B1 1AB,Birmingham,Let",
      "Jo Lee,jo@x.co.uk,3 C Road,NW1 1AA,Camden,becoming let",
    ].join("\n") }));
    expect(r.data).toMatchObject({ ok: true, imported: 3, total: 3, ready: 3, skipped: 0, new_landlords: 2, matched_landlords: 0, errors: [] });
    const two = (await call("/properties", { cookie: a.cookie })).data.properties.find((p: any) => p.address === "2 A Road");
    expect((await call(`/properties/${two.id}/status`, as(a, { body: { status: "property_registered", registered_on: "2027-01-15" } }))).status).toBe(200);
    return a;
  }
  const ids = async (a: Auth) => Object.fromEntries((await call("/board", { cookie: a.cookie })).data.rows.map((r: any) => [r.address, r.id]));

  it("returns board rows with computed dates, fee totals and sources", async () => {
    const a = await seeded();
    const r = await call("/board", { cookie: a.cookie });
    expect(r.data.as_of).toBe("2027-02-20");
    expect(r.data.rows.map((x: any) => [x.address, x.status, x.window_days_left, x.clock, x.renewal_date])).toEqual([
      ["1 A Road", "not_started", 22, "none", "2028-01-15"],
      ["2 A Road", "property_registered", 22, "overdue", "2028-01-15"],
      ["3 C Road", "not_started", 236, "none", null],
    ]);
    expect(r.data.totals).toMatchObject({ properties: 3, in_scope: 3, registered: 1 });
    expect(r.data.totals.fee_estimate_pence).toBeGreaterThan(0);
    expect(r.data.fee_label).toBe("Estimate, from GOV.UK's formula");
    expect((await call("/board?region=London", { cookie: a.cookie })).data.rows).toHaveLength(1);
    expect((await call("/board?overdue28=1", { cookie: a.cookie })).data.rows.map((x: any) => x.address)).toEqual(["2 A Road"]);
    expect((await call("/board?due30=1&sort=address&dir=desc", { cookie: a.cookie })).data.rows.map((x: any) => x.address)).toEqual(["1 A Road"]);
    expect((await call("/board?as_of=2027-13-01", { cookie: a.cookie })).status).toBe(400);
    expect((await call("/board?sort=password_hash", { cookie: a.cookie })).status).toBe(400);
  });
  it("lists chase rows, window rows first, with the agency's chaser email", async () => {
    const a = await seeded();
    const r = await call("/chase", { cookie: a.cookie });
    expect(r.data.rows.map((x: any) => [x.address, x.group])).toEqual([["1 A Road", "window"], ["2 A Road", "clock"]]);
    expect(r.data.rows[0].message).toMatch(/^Hello Sam Patel,/);
    expect(r.data.rows[0].message).toMatch(/\[agency email\]/);
    expect(r.data.rows[0].message).toMatch(/Thank you,\nAcme Lettings$/);
    await call("/account", as(a, { method: "PATCH", body: { chaser_email: "Lets@Acme.co.uk" } }));
    const again = await call("/chase", { cookie: a.cookie });
    expect(again.data.chaser_email).toBe("lets@acme.co.uk");
    expect(again.data.rows[0].message).toContain("lets@acme.co.uk");
  });
  it("exports the board as CSV with readable columns and serves the header-only template", async () => {
    const a = await seeded();
    const r = await call("/export.csv?region=West%20Midlands", { cookie: a.cookie });
    expect(r.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(r.headers.get("content-disposition")).toBe('attachment; filename="rra-board-2027-02-20.csv"');
    const lines = r.text.split("\r\n").filter(Boolean);
    expect(lines).toHaveLength(3);
    expect(lines[0].startsWith("Address,Postcode,Landlord,")).toBe(true);
    expect(lines[2]).toContain("Property registered");
    const t = (await call("/import/template.csv", { cookie: a.cookie })).text;
    expect(t.trim()).toBe("landlord_name,landlord_email,landlord_phone,landlord_number,address,postcode,council,let_status");
  });
  it("imports the good rows, reports the bad ones, supports dry runs and reuses existing landlords", async () => {
    const a = await seeded();
    const csv = [
      "landlord_name,landlord_email,address,postcode,council,let_status,status",
      "Kim,kim@x.co.uk,9 Z Road,B1 1AA,Birmingham,let,property_registered",
      "Bad,bad,8 Y Road,ZZ,Nowhere,let,",
      "Sam Patel,sam@x.co.uk,1  a road,b11aa,Birmingham,let,",
    ].join("\n");
    const dry = await call("/import?dry_run=1", as(a, { csv }));
    expect(dry.data).toMatchObject({ dry_run: true, imported: 0, total: 3, ready: 1, skipped: 2, new_landlords: 1 });
    expect(dry.data.errors.map((e: any) => [e.row, e.column])).toEqual([[1, "status"], [3, "landlord_email"], [3, "postcode"], [3, "council"], [4, "address"]]);
    expect(dry.data.errors[3].message).toBe('"Nowhere" is not in the council list. Check the name on GOV.UK Find your local council.');
    expect((await call("/properties", { cookie: a.cookie })).data.properties).toHaveLength(3);

    const real = await call("/import", as(a, { csv }));
    expect(real.data).toMatchObject({ dry_run: false, imported: 1, skipped: 2 });
    const kim = (await call("/board", { cookie: a.cookie })).data.rows.find((r: any) => r.address === "9 Z Road");
    expect(kim.status).toBe("not_started");

    await call("/import", as(a, { csv: "landlord_name,landlord_email,address,postcode,council,let_status\nSam Patel,sam@x.co.uk,4 A Road,B1 1AA,Birmingham,let" }));
    const landlords = (await call("/landlords", { cookie: a.cookie })).data.landlords;
    expect(landlords.map((l: any) => [l.email, l.property_count])).toEqual([["jo@x.co.uk", 1], ["kim@x.co.uk", 1], ["sam@x.co.uk", 3]]);
  });
  it("refuses files it can't read as a whole", async () => {
    const a = await signup();
    const r = await call("/import", as(a, { csv: "landlord_name,address\nSam,1 A Road" }));
    expect([r.status, r.data.error]).toEqual([400, "invalid_file"]);
    expect(r.data.message).toBe("The file is missing these columns: landlord_email, postcode, council, let_status. Download the template to see the columns.");
    expect((await call("/import", as(a, { method: "POST", csv: "" }))).data.message).toMatch(/empty/);
  });
  it("warns when a known landlord's phone or number differs, and keeps the saved details (QA m-3)", async () => {
    const a = await signup();
    await call("/landlords", as(a, { body: { name: "Sam Patel", email: "sam@x.co.uk", phone: "0121 000 0000", landlord_number: "L-1111-1111" } }));
    const csv = [
      "landlord_name,landlord_email,landlord_phone,landlord_number,address,postcode,council,let_status",
      "Sam Patel,sam@x.co.uk,0121 999 9999,L-2222-2222,1 A Road,B1 1AA,Birmingham,let",
      "Sam Patel,sam@x.co.uk,0121 999 9999,,2 A Road,B1 1AB,Birmingham,let",
      "Jo Lee,jo@x.co.uk,020 7000 0000,L-3333-3333,3 C Road,NW1 1AA,Camden,let",
      "Jo Lee,jo@x.co.uk,,L-4444-4444,4 C Road,NW1 1AB,Camden,let",
      "Jo Lee,jo@x.co.uk,(020) 7000-0000,,5 C Road,NW1 1AD,Camden,let",
    ].join("\n");
    const r = await call("/import", as(a, { csv }));
    expect(r.data).toMatchObject({ imported: 5, skipped: 0, matched_landlords: 1, new_landlords: 1, errors: [] });
    expect(r.data.warnings.map((w: any) => [w.row, w.column])).toEqual([[2, "landlord_phone"], [2, "landlord_number"], [5, "landlord_number"]]);
    expect(r.data.warnings[0].message).toBe("sam@x.co.uk already has phone 0121 000 0000 (already saved). This row's phone was not used. Edit the landlord to change it.");
    expect(r.data.warnings[2].message).toMatch(/already has landlord number L-3333-3333 \(row 4\)/);
    const landlords = (await call("/landlords", { cookie: a.cookie })).data.landlords;
    expect(landlords.map((l: any) => [l.email, l.phone, l.landlord_number])).toEqual([["jo@x.co.uk", "020 7000 0000", "L-3333-3333"], ["sam@x.co.uk", "0121 000 0000", "L-1111-1111"]]);
  });
  it("rolls back the ready rows together if the database rejects one", async () => {
    const a = await seeded();
    db.raw.prepare("CREATE TRIGGER no_z BEFORE INSERT ON properties WHEN NEW.address = 'Z' BEGIN SELECT RAISE(ABORT, 'nope'); END").all();
    const r = await call("/import", as(a, { csv: "landlord_name,landlord_email,address,postcode,council,let_status\nNew,new@x.co.uk,Y,B1 1AA,Birmingham,let\nNew,new@x.co.uk,Z,B1 1AB,Birmingham,let" }));
    expect(r.status).toBe(500);
    expect((await call("/properties", { cookie: a.cookie })).data.properties).toHaveLength(3);
    expect((await call("/landlords", { cookie: a.cookie })).data.landlords).toHaveLength(2);
  });
  it("archives a property out of the board, chase list and counts, and undoes it", async () => {
    const a = await seeded();
    const b = await signup("b@beta.co.uk", "Beta");
    const id = (await ids(a))["1 A Road"];
    expect((await call(`/properties/${id}/archive`, as(b, { body: {} }))).status).toBe(404);
    expect((await call(`/properties/${id}/restore`, as(b, { body: {} }))).status).toBe(404);
    const r = await call(`/properties/${id}/archive`, as(a, { body: {} }));
    expect(r.data.property.archived_at).toBeTruthy();
    const board = (await call("/board", { cookie: a.cookie })).data;
    expect(board.rows.map((x: any) => x.address)).toEqual(["2 A Road", "3 C Road"]);
    expect(board.totals.properties).toBe(2);
    // The renewal date stays anchored to the landlord's first registration.
    expect(board.rows[0].renewal_date).toBe("2028-01-15");
    expect((await call("/board?archived=1", { cookie: a.cookie })).data.rows.map((x: any) => x.address)).toEqual(["1 A Road"]);
    expect((await call("/chase", { cookie: a.cookie })).data.rows.map((x: any) => x.address)).toEqual(["2 A Road"]);
    const sam = (await call("/landlords", { cookie: a.cookie })).data.landlords.find((l: any) => l.email === "sam@x.co.uk");
    expect(sam.property_count).toBe(1);
    expect((await call(`/landlords/${sam.id}`, { cookie: a.cookie })).data).toMatchObject({ archived_count: 1 });
    expect((await call("/export.csv", { cookie: a.cookie })).text).not.toContain("1 A Road");
    // A re-import of the same address is reported, not duplicated.
    const re = await call("/import?dry_run=1", as(a, { csv: "landlord_name,landlord_email,address,postcode,council,let_status\nSam Patel,sam@x.co.uk,1 A Road,B1 1AA,Birmingham,let" }));
    expect(re.data.ready).toBe(0);
    // Adding it again by hand points at the archived one.
    expect((await call("/properties", as(a, { body: { landlord_id: sam.id, address: "1 A Road", postcode: "B1 1AA", council: "Birmingham", let_status: "let" } }))).data.errors.address).toMatch(/is archived/);
    // Undo.
    // Archived properties are read-only, and archive/restore are not repeated (QA m-2).
    expect((await call(`/properties/${id}/status`, as(a, { body: { status: "landlord_registered" } }))).status).toBe(409);
    const patch = await call(`/properties/${id}`, as(a, { method: "PATCH", body: { notes: "x" } }));
    expect([patch.status, patch.data.error]).toEqual([409, "archived"]);
    expect((await call(`/properties/${id}/archive`, as(a, { body: {} }))).data.error).toBe("already_archived");
    expect((await call(`/properties/${id}/restore`, as(a, { body: {} }))).data.property.archived_at).toBeNull();
    expect((await call(`/properties/${id}/restore`, as(a, { body: {} }))).status).toBe(409);
    expect((await call("/board", { cookie: a.cookie })).data.rows).toHaveLength(3);
    expect((await call("/board?archived=1", { cookie: a.cookie })).data.rows).toEqual([]);
  });
});

describe("property extras", () => {
  it("adds a landlord inline with a new property", async () => {
    const a = await signup();
    const bad = await call("/properties", as(a, { body: { new_landlord: { name: "", email: "nope" }, address: "1 A Road", postcode: "B1 1AA", council: "Birmingham", let_status: "let" } }));
    expect(Object.keys(bad.data.errors).sort()).toEqual(["new_landlord.email", "new_landlord.name"]);
    expect((await call("/landlords", { cookie: a.cookie })).data.landlords).toEqual([]);
    const ok = await call("/properties", as(a, { body: { new_landlord: { name: "Sam", email: "sam@x.co.uk" }, address: "1 A Road", postcode: "B1 1AA", council: "Birmingham", let_status: "let" } }));
    expect(ok.status).toBe(201);
    expect(ok.data.property.landlord_name).toBe("Sam");
    const dup = await call("/properties", as(a, { body: { new_landlord: { name: "Sam", email: "SAM@x.co.uk" }, address: "2 A Road", postcode: "B1 1AA", council: "Birmingham", let_status: "let" } }));
    expect(dup.data.errors["new_landlord.email"]).toBe("A landlord with this email already exists. Choose them from the list.");
    expect((await call("/properties", as(a, { body: { address: "2 A Road", postcode: "B1 1AA", council: "Birmingham", let_status: "let" } }))).data.errors.landlord_id).toBe("Choose a landlord or add a new one.");
  });
  it("estimates the fee for a trial date without saving anything", async () => {
    const a = await signup();
    const r = await call("/fee?registered_on=2026-12-15", { cookie: a.cookie });
    expect(r.data).toMatchObject({ fee_pence: 534, fee: "£5.34", label: "Estimate, from GOV.UK's formula" });
    expect(r.data.source).toMatch(/^https:\/\/www\.gov\.uk\//);
    expect((await call("/fee?registered_on=2026-12-14", { cookie: a.cookie })).status).toBe(400);
    expect((await call("/fee?registered_on=nope", { cookie: a.cookie })).status).toBe(400);
    expect((await call("/fee?registered_on=2026-12-15")).status).toBe(401);
  });
  it("keeps GOV.UK links out of addresses, landlord names and the agency name (QA m-4)", async () => {
    const a = await signup();
    const link = "https://www.gov.uk/service/agent-link/abc123";
    const l = await call("/landlords", as(a, { body: { name: link, email: "sam@x.co.uk", phone: link } }));
    expect(l.data.errors).toMatchObject({ name: expect.stringMatching(/Don't paste links/), phone: expect.any(String) });
    const p = await call("/properties", as(a, { body: { new_landlord: { name: "Sam", email: "sam@x.co.uk" }, address: `1 A Road ${link}`, postcode: "B1 1AA", council: "Birmingham", let_status: "let" } }));
    expect(p.data.errors.address).toMatch(/Don't paste links/);
    expect((await call("/account", as(a, { method: "PATCH", body: { agency_name: link, chaser_email: "a@acme.co.uk" } }))).data.errors.agency_name).toMatch(/Don't paste links/);
    expect((await call("/signup", { body: { agency_name: `Acme gov.uk/x`, email: "z@acme.co.uk", password: "a long password", terms: true } })).data.errors.agency_name).toMatch(/Don't paste links/);
    const imp = await call("/import?dry_run=1", as(a, { csv: `landlord_name,landlord_email,address,postcode,council,let_status\n${link},sam@x.co.uk,${link},B1 1AA,Birmingham,let` }));
    expect(imp.data.errors.map((e: any) => [e.column, e.message])).toEqual([["landlord_name", expect.stringMatching(/Don't paste links/)], ["address", expect.stringMatching(/Don't paste links/)]]);
  });
  it("keeps GOV.UK links out of notes", async () => {
    const a = await signup();
    const l = (await call("/landlords", as(a, { body: { name: "Sam", email: "sam@x.co.uk" } }))).data.landlord;
    const id = (await call("/properties", as(a, { body: { landlord_id: l.id, address: "1 A Road", postcode: "B1 1AA", council: "Birmingham", let_status: "let" } }))).data.property.id;
    const r = await call(`/properties/${id}/status`, as(a, { body: { status: "agent_link_received", note: "link: https://www.gov.uk/register/abc123" } }));
    expect(r.data.errors.note).toMatch(/never stores the links GOV.UK sends you/);
    expect((await call(`/properties/${id}`, as(a, { method: "PATCH", body: { notes: "see gov.uk/x" } }))).data.errors.notes).toMatch(/Don't paste links/);
  });
  it("updates the agency name and chaser email but not the sign-in email", async () => {
    const a = await signup();
    expect((await call("/account", { cookie: a.cookie })).data).toMatchObject({ user: { email: "owner@acme.co.uk" }, agency: { name: "Acme Lettings", chaser_email: null } });
    const bad = await call("/account", as(a, { method: "PATCH", body: { agency_name: "", chaser_email: "x" } }));
    expect(Object.keys(bad.data.errors).sort()).toEqual(["agency_name", "chaser_email"]);
    const ok = await call("/account", as(a, { method: "PATCH", body: { agency_name: "Acme Homes", chaser_email: "lets@acme.co.uk", email: "evil@x.co.uk" } }));
    expect(ok.data).toMatchObject({ user: { email: "owner@acme.co.uk" }, agency: { name: "Acme Homes", chaser_email: "lets@acme.co.uk" } });
    expect((await call("/session", { cookie: a.cookie })).data.agency).toEqual({ name: "Acme Homes", chaser_email: "lets@acme.co.uk" });
    expect((await call("/account", { method: "PATCH", body: { agency_name: "X" }, cookie: a.cookie })).status).toBe(403);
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
    expect(m.data.note).toMatch(/never stores your GOV.UK password/);
  });
});

describe("test clock (local smoke only)", () => {
  it("pins today only for localhost requests with a valid date", () => {
    const env = { RRA_TEST_TODAY: "2027-03-18" } as Env;
    expect(testToday(env, new URL("http://localhost:8789/rra/api/board"))).toBe("2027-03-18");
    expect(testToday(env, new URL("http://127.0.0.1:8789/rra/api/board"))).toBe("2027-03-18");
    expect(testToday(env, new URL("https://app.plainlab.dev/rra/api/board"))).toBeNull();
    expect(testToday({ RRA_TEST_TODAY: "18/03/2027" } as Env, new URL("http://localhost/"))).toBeNull();
    expect(testToday({} as Env, new URL("http://localhost/"))).toBeNull();
  });
});
