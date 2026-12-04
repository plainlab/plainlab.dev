import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EMAIL_RE, handleWaitlist, isHoneypotFilled, isProject, originAllowed, parseBody, PROJECTS, validate, type Env } from "../server/waitlist";

const good = { project: "cbam", email: "Name@Example.co.uk ", consent: "yes" };

describe("projects", () => {
  it("knows the six waitlists, with cbam-vault separate from cbam", () => {
    expect(Object.keys(PROJECTS).sort()).toEqual(["cbam", "cbam-vault", "councils", "rra", "short-lets-england", "short-lets-scotland"]);
    expect(isProject("cbam-vault")).toBe(true);
    const r = validate({ project: "cbam-vault", email: "a@b.co", consent: "yes", detail: "calculator: vault offer 19 GBP per month" });
    expect(r.ok && r.signup).toMatchObject({ project: "cbam-vault", detail: "calculator: vault offer 19 GBP per month" });
  });
  it("rejects unknown and inherited keys", () => {
    expect(isProject("rra")).toBe(true);
    expect(isProject("toString")).toBe(false);
    expect(isProject("mergram")).toBe(false);
    expect(isProject(undefined)).toBe(false);
  });
});

describe("parseBody", () => {
  it("reads urlencoded forms", () => {
    expect(parseBody("project=rra&email=a%40b.co&consent=yes", "application/x-www-form-urlencoded; charset=UTF-8"))
      .toEqual({ project: "rra", email: "a@b.co", consent: "yes" });
  });
  it("reads JSON objects and keeps only strings and booleans", () => {
    expect(parseBody('{"email":"a@b.co","consent":true,"n":3,"x":{"y":1}}', "application/json")).toEqual({ email: "a@b.co", consent: "yes" });
  });
  it("rejects bad JSON, arrays and other content types", () => {
    expect(parseBody("{", "application/json")).toBeNull();
    expect(parseBody("[]", "application/json")).toBeNull();
    expect(parseBody("a=b", "text/plain")).toBeNull();
    expect(parseBody("a=b", "multipart/form-data; boundary=x")).toBeNull();
  });
});

describe("validate", () => {
  it("accepts a minimal sign-up and normalises the email", () => {
    const r = validate(good);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.signup).toMatchObject({ project: "cbam", email: "name@example.co.uk", name: null, company: null, detail: null });
  });
  it("requires project, email and consent", () => {
    const r = validate({ project: "nope", email: "not-an-email" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["consent", "email", "project"]);
  });
  it.each(["a@b", "a b@c.co", "@b.co", "a@.co", "a@b.c", "x@y.co<script>", "a@x..co", "a@-x.co", "a@x-.co", "a@x.c0m", "a<b@x.co"])("rejects email %s", (email) => {
    expect(validate({ ...good, email }).ok).toBe(false);
  });
  it.each(["name+tag@sub.example.co.uk", "o'brien@example.com", "a.b@x-y.io", "x@xn--bcher-kva.example"])("accepts email %s", (email) => {
    expect(validate({ ...good, email }).ok).toBe(true);
  });
  it("uses the same email pattern as the browser script", () => {
    const js = readFileSync("src/static/assets/forms.js", "utf8");
    expect(js).toContain(`var EMAIL_RE = ${EMAIL_RE.toString()};`);
  });
  it("rejects over-long optional fields", () => {
    const r = validate({ ...good, name: "x".repeat(101), company: "y".repeat(151), detail: "z".repeat(201) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["company", "detail", "name"]);
  });
  it("keeps optional fields, strips control characters and stores only the referrer host", () => {
    const r = validate({ ...good, name: " Ann\u0000 Lee ", detail: "Medway", referrer: "https://www.google.com/search?q=x", utm_source: "linkedin" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.signup).toMatchObject({ name: "Ann  Lee", detail: "Medway", referrer_host: "www.google.com", utm_source: "linkedin" });
  });
  it("ignores a malformed referrer", () => {
    const r = validate({ ...good, referrer: "not a url" });
    expect(r.ok && r.signup.referrer_host).toBeNull();
  });
});

describe("originAllowed", () => {
  const url = "https://plainlab.dev/api/waitlist";
  it("allows the site's own origin and listed origins", () => {
    expect(originAllowed("https://plainlab.dev", url, "")).toBe(true);
    expect(originAllowed("https://preview.plainlab-dev.pages.dev", url, "https://plainlab.dev, https://preview.plainlab-dev.pages.dev")).toBe(true);
    expect(originAllowed("http://localhost:8788", "http://localhost:8788/api/waitlist", "https://plainlab.dev")).toBe(true);
  });
  it("blocks missing and foreign origins", () => {
    expect(originAllowed(null, url, "https://plainlab.dev")).toBe(false);
    expect(originAllowed("https://evil.example", url, "https://plainlab.dev")).toBe(false);
    expect(originAllowed("https://plainlab.dev.evil.example", url, "https://plainlab.dev")).toBe(false);
  });
});

describe("honeypot", () => {
  it("flags a filled hidden field", () => {
    expect(isHoneypotFilled({ website: "http://spam" })).toBe(true);
    expect(isHoneypotFilled({ website: "  " })).toBe(false);
    expect(isHoneypotFilled({})).toBe(false);
  });
});

// A stand-in for D1 that runs the four statements handleWaitlist uses, with the UNIQUE (project, email)
// key from migrations/0001_waitlist.sql, so the handler's real INSERT ... ON CONFLICT path is tested.
function fakeDb() {
  const waitlist: Array<Record<string, unknown>> = [];
  let hits: Array<{ key: string; ts: number }> = [];
  const prepare = (sql: string) => {
    let args: unknown[] = [];
    const stmt = {
      bind: (...a: unknown[]) => { args = a; return stmt; },
      run: async () => {
        if (sql.startsWith("DELETE FROM rate_hits")) hits = hits.filter((h) => h.ts >= (args[0] as number));
        else if (sql.startsWith("INSERT INTO rate_hits")) hits.push({ key: args[0] as string, ts: args[1] as number });
        else if (sql.startsWith("INSERT INTO waitlist")) {
          const [project, email, name, company, detail, consent_at] = args;
          if (!waitlist.some((r) => r.project === project && r.email === email)) waitlist.push({ project, email, name, company, detail, consent_at });
        } else throw new Error(`fakeDb: unexpected SQL ${sql}`);
        return { success: true };
      },
      first: async () => {
        if (!sql.startsWith("SELECT COUNT(*) AS n FROM rate_hits")) throw new Error(`fakeDb: unexpected SQL ${sql}`);
        return { n: hits.filter((h) => h.key === args[0] && h.ts > (args[1] as number)).length };
      },
    };
    return stmt;
  };
  return { db: { prepare } as unknown as D1Database, waitlist };
}

describe("handleWaitlist: the cbam-vault list", () => {
  const send = (env: Env, body: Record<string, string>) =>
    handleWaitlist(new Request("https://plainlab.dev/api/waitlist", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://plainlab.dev", "cf-connecting-ip": "203.0.113.9" },
      body: JSON.stringify(body),
    }), env);

  it("stores a vault reservation as its own row", async () => {
    const { db, waitlist } = fakeDb();
    const res = await send({ DB: db }, { project: "cbam-vault", email: "Buyer@Example.co.uk", consent: "yes", detail: "calculator: vault offer 19 GBP per month" });
    expect(res.status).toBe(200);
    expect(waitlist).toEqual([expect.objectContaining({ project: "cbam-vault", email: "buyer@example.co.uk", detail: "calculator: vault offer 19 GBP per month" })]);
  });

  it("keeps a vault reservation from an email already on the cbam list", async () => {
    const { db, waitlist } = fakeDb();
    expect((await send({ DB: db }, { project: "cbam", email: "buyer@example.co.uk", consent: "yes", detail: "calculator: monthly reminder" })).status).toBe(200);
    expect((await send({ DB: db }, { project: "cbam-vault", email: "BUYER@example.co.uk", consent: "yes", detail: "calculator: vault offer 19 GBP per month" })).status).toBe(200);
    expect(waitlist.map((r) => [r.project, r.email, r.detail])).toEqual([
      ["cbam", "buyer@example.co.uk", "calculator: monthly reminder"],
      ["cbam-vault", "buyer@example.co.uk", "calculator: vault offer 19 GBP per month"],
    ]);
    // A repeat on either list still adds nothing and gives the same answer.
    expect((await send({ DB: db }, { project: "cbam-vault", email: "buyer@example.co.uk", consent: "yes" })).status).toBe(200);
    expect(waitlist).toHaveLength(2);
  });
});
