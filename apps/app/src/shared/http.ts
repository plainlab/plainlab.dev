// Response helpers, body reading with a size cap, cookies and the same-origin check.

import { originAllowed } from "../../../../server/waitlist";

// Every API response carries these. X-Robots-Tag keeps app.plainlab.dev out of search results: static
// files get it from public/_headers, which Cloudflare Pages doesn't apply to Functions' responses.
export const API_HEADERS = {
  "x-robots-tag": "noindex",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
};

/** Adds X-Robots-Tag: noindex to a Functions response that lacks it (used by every functions/ entry point). */
export function noindex(res: Response): Response {
  if (res.headers.get("x-robots-tag")) return res;
  const out = new Response(res.body, res);
  out.headers.set("x-robots-tag", "noindex");
  return out;
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, public details?: Record<string, unknown>) {
    super(code);
  }
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...API_HEADERS, ...headers } });
}

export const fail = (status: number, error: string, details: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  json(status, { ok: false, error, ...details }, headers);

export function csvResponse(body: string, filename: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${filename}"`, ...API_HEADERS },
  });
}

async function readText(request: Request, max: number): Promise<string> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > max) throw new HttpError(413, "too_large");
  const text = await request.text();
  if (new TextEncoder().encode(text).length > max) throw new HttpError(413, "too_large");
  return text;
}

/** Reads a JSON object body (only application/json, so plain HTML forms from other sites can't post). */
export async function readJson(request: Request, max = 16 * 1024): Promise<Record<string, unknown>> {
  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") throw new HttpError(415, "unsupported_body");
  const text = await readText(request, max);
  let data: unknown;
  try {
    data = JSON.parse(text || "{}");
  } catch {
    throw new HttpError(400, "bad_json");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new HttpError(400, "bad_json");
  return data as Record<string, unknown>;
}

export async function readCsv(request: Request, max: number): Promise<string> {
  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "text/csv" && type !== "text/plain") throw new HttpError(415, "unsupported_body");
  return readText(request, max);
}

export function getCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** HttpOnly, Secure, SameSite=Lax, host-only (the __Host- prefix forbids a Domain and requires Path=/). */
export const setCookie = (name: string, value: string, maxAgeSeconds: number) =>
  `${name}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;

export const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * True when a state-changing request comes from this site: its Origin is our own origin (or listed in
 * ALLOWED_ORIGINS); browsers that send no Origin must send Sec-Fetch-Site: same-origin.
 */
export function sameOrigin(request: Request, allowed: string | undefined): boolean {
  const origin = request.headers.get("origin");
  if (origin) return originAllowed(origin, request.url, allowed);
  return request.headers.get("sec-fetch-site") === "same-origin";
}
