// Waitlist logic for POST /api/waitlist. Kept outside functions/ so Pages doesn't route it.
// Pure helpers (parse, validate, origin check) are unit-tested in tests/waitlist.test.ts;
// handleWaitlist is exercised end to end by scripts/smoke.mjs against `wrangler pages dev`.

export const PROJECTS = {
  rra: { label: "RRA Register Tracker", page: "/rra/" },
  councils: { label: "Council licensing pages", page: "/rra/councils/" },
  "short-lets-england": { label: "England short-let register", page: "/short-lets/" },
  "short-lets-scotland": { label: "Scotland short-let licence renewals", page: "/short-lets/scotland/" },
  cbam: { label: "UK CBAM threshold tracker", page: "/cbam/" },
  // Its own list (owner decision, 4 Dec 2026): the UNIQUE (project, email) key means a vault
  // reservation from someone already on "cbam" is stored as a second row, not dropped.
  "cbam-vault": { label: "UK CBAM records vault", page: "/cbam/calculator/" },
} as const;

export type Project = keyof typeof PROJECTS;
export const isProject = (v: unknown): v is Project => typeof v === "string" && Object.hasOwn(PROJECTS, v);

export const MAX_BODY_BYTES = 8 * 1024;
export const RATE_WINDOW_MS = 10 * 60 * 1000;
const HONEYPOT = "website";

export interface Env {
  DB: D1Database;
  ALLOWED_ORIGINS?: string;
  RATE_LIMIT?: string;
}

export interface Signup {
  project: Project;
  email: string;
  name: string | null;
  company: string | null;
  detail: string | null;
  referrer_host: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
}

export type Fields = Record<string, string>;
export type Errors = Partial<Record<"project" | "email" | "consent" | "name" | "company" | "detail", string>>;

// Local part: no spaces, quotes or angle brackets. Domain: dot-separated letters, digits and hyphens
// (no empty labels such as "a@x..co"), ending in a letters-only top-level domain.
export const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/** Parses a JSON or urlencoded body into string fields. Returns null for anything else. */
export function parseBody(text: string, contentType: string): Fields | null {
  const type = contentType.split(";")[0].trim().toLowerCase();
  if (type === "application/json") {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return null;
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const out: Fields = {};
    for (const [k, v] of Object.entries(data)) {
      if (typeof v === "string") out[k] = v;
      else if (typeof v === "boolean") out[k] = v ? "yes" : "";
    }
    return out;
  }
  if (type === "application/x-www-form-urlencoded") {
    return Object.fromEntries(new URLSearchParams(text));
  }
  return null;
}

const clean = (v: string | undefined) => (v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
const optional = (v: string | undefined, max: number): string | null | false => {
  const s = clean(v);
  if (!s) return null;
  return s.length > max ? false : s;
};

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host.slice(0, 253) || null;
  } catch {
    return null;
  }
}

/** Validates the fields; returns the row to store, or the per-field errors. */
export function validate(fields: Fields): { ok: true; signup: Signup } | { ok: false; errors: Errors } {
  const errors: Errors = {};
  const project = clean(fields.project);
  if (!isProject(project)) errors.project = "Unknown project.";
  const email = clean(fields.email).toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) errors.email = "Enter an email address, like name@example.co.uk.";
  if (!["yes", "on", "true", "1"].includes(clean(fields.consent).toLowerCase()))
    errors.consent = "Tick the box so we can email you about this project.";
  const name = optional(fields.name, 100);
  if (name === false) errors.name = "Use 100 characters or fewer.";
  const company = optional(fields.company, 150);
  if (company === false) errors.company = "Use 150 characters or fewer.";
  const detail = optional(fields.detail, 200);
  if (detail === false) errors.detail = "Use 200 characters or fewer.";
  if (Object.keys(errors).length) return { ok: false, errors };
  const utm = (k: string) => clean(fields[k]).slice(0, 100) || null;
  return {
    ok: true,
    signup: {
      project: project as Project,
      email,
      name: name || null,
      company: company || null,
      detail: detail || null,
      referrer_host: hostOf(fields.referrer),
      utm_source: utm("utm_source"),
      utm_medium: utm("utm_medium"),
      utm_campaign: utm("utm_campaign"),
    },
  };
}

/** True when the Origin header is the site's own origin or listed in ALLOWED_ORIGINS. */
export function originAllowed(origin: string | null, requestUrl: string, allowed: string | undefined): boolean {
  if (!origin) return false;
  if (origin === new URL(requestUrl).origin) return true;
  return (allowed ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .includes(origin);
}

export const isHoneypotFilled = (fields: Fields) => clean(fields[HONEYPOT]) !== "";

async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Records a hit and returns false when this IP has used up its allowance for the window. */
async function underRateLimit(env: Env, ip: string, now: number): Promise<boolean> {
  const limit = Math.max(1, Number.parseInt(env.RATE_LIMIT ?? "5", 10) || 5);
  const key = await sha256(`waitlist|${new Date(now).toISOString().slice(0, 10)}|${ip}`);
  await env.DB.prepare("DELETE FROM rate_hits WHERE ts < ?").bind(now - 6 * RATE_WINDOW_MS).run();
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM rate_hits WHERE key = ? AND ts > ?")
    .bind(key, now - RATE_WINDOW_MS)
    .first<{ n: number }>();
  if ((row?.n ?? 0) >= limit) return false;
  await env.DB.prepare("INSERT INTO rate_hits (key, ts) VALUES (?, ?)").bind(key, now).run();
  return true;
}

// _headers only covers static files, so the function sets its own.
const API_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...API_HEADERS },
  });
const redirect = (location: string) =>
  new Response(null, { status: 303, headers: { location, ...API_HEADERS } });

/** Any method other than POST. */
export const methodNotAllowed = () =>
  new Response(JSON.stringify({ ok: false, error: "method_not_allowed" }), {
    status: 405,
    headers: { "content-type": "application/json; charset=utf-8", allow: "POST", ...API_HEADERS },
  });

export async function handleWaitlist(request: Request, env: Env, now = Date.now()): Promise<Response> {
  const wantsJson = (request.headers.get("content-type") ?? "").includes("application/json");
  const fail = (status: number, error: string, fields: Fields | null, errors?: Errors) => {
    if (wantsJson) return json(status, { ok: false, error, ...(errors ? { errors } : {}) });
    const page = fields && isProject(fields.project) ? PROJECTS[fields.project].page : "/";
    return redirect(`${page}#waitlist-${status === 429 ? "rate" : "invalid"}`);
  };

  if (!originAllowed(request.headers.get("origin"), request.url, env.ALLOWED_ORIGINS))
    return json(403, { ok: false, error: "origin" });

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return json(413, { ok: false, error: "too_large" });
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return json(413, { ok: false, error: "too_large" });

  const fields = parseBody(text, request.headers.get("content-type") ?? "");
  if (!fields) return json(415, { ok: false, error: "unsupported_body" });

  // Bots that fill the hidden field get a normal-looking success and nothing is stored.
  if (isHoneypotFilled(fields)) return wantsJson ? json(200, { ok: true }) : redirect("/thanks/");

  const result = validate(fields);
  if (!result.ok) return fail(400, "invalid", fields, result.errors);

  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (!(await underRateLimit(env, ip, now))) return fail(429, "rate_limited", fields);

  const s = result.signup;
  await env.DB.prepare(
    `INSERT INTO waitlist (project, email, name, company, detail, consent_at, referrer_host, utm_source, utm_medium, utm_campaign)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (project, email) DO NOTHING`,
  )
    .bind(s.project, s.email, s.name, s.company, s.detail, new Date(now).toISOString(), s.referrer_host, s.utm_source, s.utm_medium, s.utm_campaign)
    .run();

  // Same answer for new and repeat sign-ups, so the form can't be used to test who is on a list.
  return wantsJson ? json(200, { ok: true }) : redirect(`/thanks/?project=${s.project}`);
}
