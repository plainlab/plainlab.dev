// Polar (https://polar.sh) client for both apps: hosted checkout, the customer portal, and webhook
// signature checks. Follows ~/Projects/glowingfables/src/lib/polar.ts. The access token, webhook
// secrets and product IDs all come from env; nothing about the Polar account lives in the repo.
//
// The server defaults to Polar's sandbox (https://sandbox-api.polar.sh). Only POLAR_SERVER=production
// talks to the live API.
//
// Polar's organisation is shared with other PlainLab products, so the account travels in checkout
// metadata ({ app, account_id, plainlab_user_id }, which Polar copies to the subscription) rather than
// as Polar's external customer id, which can't be changed once set and must be unique in the
// organisation (same choice as ~/Projects/mergram). account_id is the app's billing account (the agency
// for RRA); plainlab_user_id is the shared PlainLab account that bought it. Webhooks still match on
// { app, account_id }, so billing stays per app.

export const POLAR_VERSION = "2026-10";

export interface PolarEnv {
  POLAR_ACCESS_TOKEN?: string;
  /** "production" for the live API; anything else (or unset) uses the sandbox. */
  POLAR_SERVER?: string;
}

export const polarApi = (server: string | undefined) => (server === "production" ? "https://api.polar.sh" : "https://sandbox-api.polar.sh");

export class PolarError extends Error {
  constructor(public status: number, path: string) {
    super(`Polar ${path}: ${status}`);
  }
}

async function post<T>(env: PolarEnv, path: string, body: unknown): Promise<T> {
  const res = await fetch(`${polarApi(env.POLAR_SERVER)}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env.POLAR_ACCESS_TOKEN}`, "polar-version": POLAR_VERSION },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    console.error("polar request failed", { path, status: res.status, body: (await res.text().catch(() => "")).slice(0, 300) });
    throw new PolarError(res.status, path);
  }
  return (await res.json()) as T;
}

export interface CheckoutInput {
  productId: string;
  email: string;
  metadata: { app: string; account_id: string; plainlab_user_id: string };
  successUrl: string;
}

/** Opens a hosted checkout for one product and returns its URL. */
export async function createCheckout(env: PolarEnv, i: CheckoutInput): Promise<string> {
  const checkout = await post<{ url: string }>(env, "/v1/checkouts/", {
    products: [i.productId],
    customer_email: i.email,
    metadata: i.metadata,
    success_url: i.successUrl,
  });
  return checkout.url;
}

/** A short-lived link into Polar's customer portal (change or cancel the plan, invoices, card). */
export async function customerPortalUrl(env: PolarEnv, customerId: string, returnUrl: string): Promise<string> {
  const session = await post<{ customer_portal_url: string }>(env, "/v1/customer-sessions/", { customer_id: customerId, return_url: returnUrl });
  return session.customer_portal_url;
}

const TOLERANCE_S = 5 * 60;

function base64Bytes(s: string): Uint8Array | undefined {
  try {
    return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  } catch {
    return undefined;
  }
}

/**
 * Checks a Standard Webhooks signature: HMAC-SHA256 of `id.timestamp.body`, base64, in
 * `webhook-signature` as space-separated `v1,<sig>` entries, sent within 5 minutes. The key is the
 * base64 part of a `whsec_` secret; older Polar secrets sign with the secret's own bytes, so both are tried.
 */
export async function verifySignature(secret: string, headers: Headers, body: string, now = Date.now()): Promise<boolean> {
  const id = headers.get("webhook-id");
  const timestamp = headers.get("webhook-timestamp");
  const signatures = headers.get("webhook-signature");
  if (!secret || !id || !timestamp || !signatures) return false;
  const sentAt = Number(timestamp);
  if (!Number.isFinite(sentAt) || Math.abs(now / 1000 - sentAt) > TOLERANCE_S) return false;

  const keys = [base64Bytes(secret.replace(/^whsec_/, "")), new TextEncoder().encode(secret)].filter((k) => k?.length) as Uint8Array[];
  const signed = new TextEncoder().encode(`${id}.${timestamp}.${body}`);
  const candidates = signatures.split(" ").flatMap((s) => {
    const [version, sig] = s.split(",");
    const bytes = version === "v1" && sig ? base64Bytes(sig) : undefined;
    return bytes ? [bytes] : [];
  });
  for (const raw of keys) {
    const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    for (const sig of candidates) if (await crypto.subtle.verify("HMAC", key, sig, signed)) return true;
  }
  return false;
}

export interface SubscriptionEvent {
  type: string;
  subscriptionId: string;
  customerId: string;
  productId: string;
  /** Polar's status: incomplete, incomplete_expired, trialing, active, past_due, canceled, unpaid, paused, trial_ended. */
  status: string;
  app: string | null;
  accountId: number | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** When Polar last changed the subscription; older events than the stored one are ignored. */
  modifiedAt: string;
}

/** Reads a subscription.* webhook payload; anything else (orders, checkouts, customers) gives null. */
export function parseSubscriptionEvent(payload: any): SubscriptionEvent | null {
  const type = payload?.type;
  const d = payload?.data;
  if (typeof type !== "string" || !type.startsWith("subscription.") || !d || typeof d.id !== "string") return null;
  const accountRaw = d.metadata?.account_id;
  const accountId = typeof accountRaw === "number" || (typeof accountRaw === "string" && /^\d{1,12}$/.test(accountRaw)) ? Number(accountRaw) : null;
  return {
    type,
    subscriptionId: d.id,
    customerId: String(d.customer_id ?? d.customer?.id ?? ""),
    productId: String(d.product_id ?? d.product?.id ?? ""),
    status: String(d.status ?? ""),
    app: typeof d.metadata?.app === "string" ? d.metadata.app : null,
    accountId: Number.isSafeInteger(accountId) ? accountId : null,
    currentPeriodEnd: typeof d.current_period_end === "string" ? d.current_period_end : null,
    cancelAtPeriodEnd: d.cancel_at_period_end === true,
    modifiedAt: String(d.modified_at ?? d.created_at ?? new Date(0).toISOString()),
  };
}

/** Statuses that keep a plan's limits. A canceled-at-period-end subscription stays "active" until Polar revokes it. */
export const LIVE_STATUSES = new Set(["active", "trialing", "past_due"]);
