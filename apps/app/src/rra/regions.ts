// Registration windows per region and the council → region lookup.
// Windows: src/data/rra-regions.json (GOV.UK landlord guidance, Source A in the MVP spec).
// Councils: apps/app/src/data/councils-to-regions.json, made by Vega from GOV.UK's PDF
// "Regions of England and their local councils" (Source C). Migration 0002 seeds the same list
// into the `councils` table; tests/councils.test.ts keeps the two identical.

import regionsFile from "../../../../src/data/rra-regions.json";
import councilsFile from "../data/councils-to-regions.json";
import { parseLongDate, type ISODate } from "../shared/dates";

export interface RegionWindow {
  region: string;
  opens: ISODate;
  /** Last day of the window: GOV.UK says the end date is "before midnight", so this day still counts. */
  closes: ISODate;
}

export interface Council {
  name: string;
  region: string;
  note?: string;
}

export const REGION_SOURCE = regionsFile.source;
export const COUNCIL_SOURCE = councilsFile.source;

export const REGIONS: RegionWindow[] = regionsFile.regions.map(([region, opens, closes]) => ({
  region,
  opens: parseLongDate(opens),
  closes: parseLongDate(closes),
}));

export const COUNCILS: Council[] = councilsFile.councils.map((c: { name: string; region: string; note?: string }) => ({
  name: c.name,
  region: c.region,
  ...(c.note ? { note: c.note } : {}),
}));

export const regionWindow = (region: string): RegionWindow | null => REGIONS.find((r) => r.region === region) ?? null;

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// Words people often leave off when typing a council name ("Birmingham" for "Birmingham City Council").
const SUFFIXES = /\s+(metropolitan borough council|city council|borough council|district council|county council|council)$/;
const PREFIXES = /^(royal borough of|london borough of|council of the|city of)\s+/;
const short = (n: string) => n.replace(SUFFIXES, "").replace(PREFIXES, "");

const exact = new Map<string, Council>();
const loose = new Map<string, Council | null>(); // null = more than one council shortens to this
for (const c of COUNCILS) {
  exact.set(norm(c.name), c);
  const k = short(norm(c.name));
  loose.set(k, loose.has(k) && loose.get(k) !== c ? null : c);
}

// Names people use that GOV.UK's PDF prints differently (QA 2026-12-04 m-9). Keys are normalised
// names, matched before or after the "Council" suffix is removed.
// "Newcastle" and "Richmond" alone stay unmatched: they could mean Newcastle-under-Lyme (Staffordshire)
// or Richmondshire (North Yorkshire), which are in other regions.
const ALIASES: Record<string, string> = {
  "bournemouth christchurch and poole": "Bournemouth",
  bcp: "Bournemouth",
  "newcastle city": "Newcastle upon Tyne City Council",
  "newcastle city council": "Newcastle upon Tyne City Council",
};
for (const [alias, name] of Object.entries(ALIASES)) {
  const c = COUNCILS.find((x) => x.name === name);
  if (!c) throw new Error(`council alias ${alias} points at unknown council ${name}`);
  if (!loose.has(alias)) loose.set(alias, c);
}

/**
 * Finds a council from GOV.UK's list by its printed name, ignoring case, punctuation, "&" vs "and"
 * and a trailing "Council"/"City Council"/etc. Returns null when nothing (or more than one) matches.
 * The PDF prints "Bournemouth" and "Christchurch and Poole Council" as two bullets (one council,
 * "Bournemouth, Christchurch and Poole Council", in the South West either way); the full name and
 * "BCP Council" match the "Bournemouth" entry.
 */
export function findCouncil(input: string): Council | null {
  const n = norm(input);
  if (!n) return null;
  return exact.get(n) ?? loose.get(n) ?? loose.get(short(n)) ?? null;
}

export const regionForCouncil = (input: string): string | null => findCouncil(input)?.region ?? null;

/** For "not in the council list" messages: the first council whose name starts with the input's first word. */
export function suggestCouncil(input: string): Council | null {
  const first = norm(input).split(" ")[0];
  if (!first) return null;
  return COUNCILS.find((c) => norm(c.name).startsWith(first)) ?? null;
}
