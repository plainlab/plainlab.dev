// @ts-check
// Countries of origin for the CBAM calculator: the full ISO 3166-1 list in data/countries.json (its
// `source` block cites where it came from), grouped for HMRC's origin rule. No DOM, no network.
import { EU_EEA_CH } from "./calc.js?v=edf47b8d";

/**
 * @typedef {"EU" | "EEA" | "CH" | "UK" | null} OriginGroup
 * @typedef {{ code: string, name: string, group: OriginGroup, aliases?: string[] }} Country
 * @typedef {{ countries: Country[], customsCodes: Country[] }} CountriesFile
 * @typedef {object} Countries
 * @property {Country[]} all              every country and customs code, sorted by name
 * @property {(code: string) => string} name
 * @property {(code: string) => OriginGroup} group
 * @property {(text: unknown) => string | null} find  name, alias or 2-letter code → code
 */

const key = (/** @type {string} */ s) => s.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * @param {CountriesFile} data
 * @returns {Countries}
 */
export function buildCountries(data) {
  /** @type {Country[]} */
  const all = [...data.countries, ...data.customsCodes].map((c) => ({ ...c, group: c.group ?? null }));
  all.sort((a, b) => a.name.localeCompare(b.name, "en-GB"));
  /** @type {Map<string, Country>} */
  const byCode = new Map(all.map((c) => [c.code, c]));
  /** @type {Map<string, string>} */
  const byName = new Map();
  for (const c of all) {
    byName.set(key(c.name), c.code);
    for (const a of c.aliases ?? []) if (!byName.has(key(a))) byName.set(key(a), c.code);
  }
  // Safety: the groups in the data file must match calc.js, which decides what counts.
  for (const c of all) {
    const inCalc = c.code in EU_EEA_CH;
    if (inCalc !== (c.group === "EU" || c.group === "EEA" || c.group === "CH")) {
      throw new Error(`countries.json: ${c.code} group ${c.group} disagrees with EU_EEA_CH in calc.js`);
    }
  }
  return {
    all,
    name: (code) => byCode.get(code)?.name ?? code,
    group: (code) => byCode.get(code)?.group ?? null,
    find(text) {
      if (typeof text !== "string") return null;
      const t = text.trim();
      if (!t) return null;
      if (/^[A-Za-z]{2}$/.test(t)) {
        const up = t.toUpperCase();
        if (up === "UK") return "GB";
        return byCode.has(up) ? up : null;
      }
      return byName.get(key(t)) ?? null;
    },
  };
}
