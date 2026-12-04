// The council card on a Scottish property page. A council we have read (verified) shows only the
// council's own words, quoted, with their sources. Every other council shows "Check with your council"
// and a link to its licensing page, never rules. Vega's summary fields (duration, renewalHow,
// continuesWhilePending) are deliberately not in the database or the card.

import { shortDate } from "./status";

export interface CouncilRow {
  name: string;
  licensing_url: string;
  verified: number;
  checked_on: string | null;
  page_modified: string | null;
  renewal_url: string | null;
  fee_url: string | null;
  quotes_json: string | null;
  submit_before_quote: number | null;
}

export interface Quote { text: string; url: string; source: string; fees: boolean }

export type CouncilCard =
  | { state: "none" }
  | { state: "check"; council: string; heading: "Check with your council"; badge: "Rules not checked yet"; licensing_url: string }
  | {
      state: "verified";
      council: string;
      heading: string;
      badge: string;
      quotes: Quote[];
      renewal_url: string | null;
      licensing_url: string;
      page_dates: string;
      checked: string;
      /** Set only when one of the council's quotes says the renewal goes in before the licence expires. */
      submit_before: Quote | null;
    };

export const NO_PAGE_DATE = "The council's page shows no \"last modified\" date.";

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function pageDates(modified: string | null): string {
  const m = (modified ?? "").trim();
  if (!m || /^(NOT FOUND|No visible)/i.test(m)) return NO_PAGE_DATE;
  return `Page dates: ${m}`;
}

export function councilCard(council: string | null, row: CouncilRow | null): CouncilCard {
  if (!council || !row) return { state: "none" };
  if (row.verified !== 1 || !row.quotes_json || !row.checked_on)
    return { state: "check", council: row.name, heading: "Check with your council", badge: "Rules not checked yet", licensing_url: row.licensing_url };
  const raw = JSON.parse(row.quotes_json) as { text: string; url: string }[];
  const quotes = raw.map((q) => ({ text: q.text, url: q.url, source: hostOf(q.url), fees: !!row.fee_url && q.url === row.fee_url }));
  const checked = shortDate(row.checked_on);
  return {
    state: "verified",
    council: row.name,
    heading: `${row.name}: renewal rules`,
    badge: `Checked on ${checked}`,
    quotes,
    renewal_url: row.renewal_url,
    licensing_url: row.licensing_url,
    page_dates: pageDates(row.page_modified),
    checked,
    submit_before: row.submit_before_quote === null || row.submit_before_quote === undefined ? null : quotes[row.submit_before_quote] ?? null,
  };
}
