// Local-only switches. Anything here is ignored unless the request is to localhost, so a deployed
// app can't be steered by them even if a variable is set by mistake.

import { isISODate, type ISODate } from "./dates";

export const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
export const isLocal = (url: URL) => LOCAL_HOSTS.has(url.hostname);

/** A pinned "today" (YYYY-MM-DD) for smoke runs, honoured only on localhost; otherwise null. */
export function pinnedToday(value: string | undefined, url: URL): ISODate | null {
  return value && isISODate(value) && isLocal(url) ? value : null;
}

/**
 * The origin used in emailed links: APP_URL when set (always set it in production), else the
 * request's own origin. Cloudflare only routes the project's own hostnames here, so that origin is ours.
 */
export const appOrigin = (appUrl: string | undefined, url: URL) => (appUrl && /^https?:\/\/[^/]+$/.test(appUrl) ? appUrl : url.origin);
