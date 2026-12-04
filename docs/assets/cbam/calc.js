// @ts-check
// UK CBAM £50,000 registration threshold: the pure calculation module behind plainlab.dev/cbam/calculator/.
// Plain ES module, no dependencies, no DOM, no network, so the static page can import it as is and
// the tests run it in Node. Money is integer pence; dates are ISO "YYYY-MM-DD" strings (UK calendar
// days, no times).
//
// Wording rule for anything shown to users: report "the first date the rolling total reached
// £50,000", never a "liability date". HMRC's worked example puts liability on the date the threshold
// was met, but HMRC's Policy summary says "Where the test is met, the person's liability to register
// begins on the day they applied the test." The two pages disagree, so the page links to both and
// this module states neither (Orion's decision, 4 Dec 2026; projects/cbam/data/open-questions.md (e)).
// It also produces no first-return date (open question (c)).
//
// Sources (opened 4 Dec 2026):
//   WORK_OUT_URL  https://www.gov.uk/guidance/work-out-the-date-youll-need-to-register-for-carbon-border-adjustment-mechanism-cbam
//   EXCLUSIONS_URL https://www.gov.uk/guidance/imported-carbon-border-adjustment-cbam-goods-that-may-not-contribute-towards-the-registration-threshold
//   POLICY_URL    https://www.gov.uk/government/publications/carbon-border-adjustment-mechanism-cbam-policy-summary/carbon-border-adjustment-mechanism-cbam-policy-summary
//   EU_EEA_URL    https://www.gov.uk/eu-eea
//   Goods lists   src/cbam/data/cbam-goods.json (Vega's copy of HMRC's five sector pages; source block inside)

export const WORK_OUT_URL =
  "https://www.gov.uk/guidance/work-out-the-date-youll-need-to-register-for-carbon-border-adjustment-mechanism-cbam";
export const EXCLUSIONS_URL =
  "https://www.gov.uk/guidance/imported-carbon-border-adjustment-cbam-goods-that-may-not-contribute-towards-the-registration-threshold";
export const POLICY_URL =
  "https://www.gov.uk/government/publications/carbon-border-adjustment-mechanism-cbam-policy-summary/carbon-border-adjustment-mechanism-cbam-policy-summary";
export const EU_EEA_URL = "https://www.gov.uk/eu-eea";

/** £50,000 in pence. HMRC: "check whether you've imported £50,000 or more of CBAM goods" (WORK_OUT_URL). */
export const THRESHOLD_PENCE = 5_000_000;

/**
 * HMRC (WORK_OUT_URL): "From 1 January 2027, on the first day of each month, check whether you've
 * imported £50,000 or more of CBAM goods into the UK in the previous 12 months."
 * "Do not include the value of CBAM goods that you imported into the UK before 1 January 2027."
 */
export const START_DATE = "2027-01-01";

/** HMRC (WORK_OUT_URL): "within the next 30 days". */
export const FORWARD_DAYS = 30;

/**
 * The value is "the value you enter" (Orion's decision). HMRC's Policy summary (POLICY_URL): "The
 * value of a CBAM good will be the same value that is used, or would be used, to calculate any
 * applicable customs duty due on its import into the UK." Whether duty or VAT is included was not
 * found (open-questions.md (a)), so the page shows this note and the link, and claims neither.
 */
export const VALUE_NOTE =
  "Use the value you enter for each import. HMRC's Policy summary says this is the value used, or that would be used, to calculate customs duty on the import.";

// ---------------------------------------------------------------------------------------------
// Dates (UTC day numbers; no time zones involved)

const DAY_MS = 86_400_000;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** @param {unknown} s @returns {s is string} */
export function isISODate(s) {
  if (typeof s !== "string") return false;
  const m = ISO_RE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

/** Accepts YYYY-MM-DD or DD/MM/YYYY (UK spreadsheets). Returns an ISO date or null. @param {unknown} s */
export function parseDate(s) {
  if (typeof s !== "string") return null;
  const t = s.trim();
  if (isISODate(t)) return t;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
  if (!m) return null;
  const iso = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return isISODate(iso) ? iso : null;
}

/** @param {string} iso */
const toDay = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY_MS;
/** @param {number} day */
const fromDay = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10);

/** @param {string} iso @param {number} n */
export const addDays = (iso, n) => fromDay(toDay(iso) + n);

/** @param {string} iso */
export const isFirstOfMonth = (iso) => isISODate(iso) && iso.endsWith("-01");

/** The first day of the month that `iso` falls in. @param {string} iso */
export const monthStart = (iso) => `${iso.slice(0, 7)}-01`;

/** @param {string} firstOfMonth @param {number} n */
function addMonthsToFirst(firstOfMonth, n) {
  const total = +firstOfMonth.slice(0, 4) * 12 + (+firstOfMonth.slice(5, 7) - 1) + n;
  return `${String(Math.floor(total / 12)).padStart(4, "0")}-${String((total % 12) + 1).padStart(2, "0")}-01`;
}

/** The last check date the calculator runs: far enough ahead for any real check, and it keeps a
 * mistyped year like 9999 from building tens of thousands of monthly checks. */
export const LAST_CHECK_DATE = "2100-12-01";

/**
 * Every first-of-month check date from `from` to `to` inclusive (`to` capped at LAST_CHECK_DATE; both rounded to month starts,
 * `from` never before 1 January 2027).
 * @param {string} to @param {string} [from]
 * @returns {string[]}
 */
export function checkDates(to, from = START_DATE) {
  if (!isISODate(to) || !isISODate(from)) throw new RangeError("checkDates needs ISO dates");
  let d = monthStart(from < START_DATE ? START_DATE : from);
  const end = monthStart(to > LAST_CHECK_DATE ? LAST_CHECK_DATE : to);
  /** @type {string[]} */
  const out = [];
  while (d <= end) {
    out.push(d);
    d = addMonthsToFirst(d, 1);
  }
  return out;
}

/**
 * The look-back window for a first-of-month check, exactly as HMRC's worked example reads (WORK_OUT_URL):
 *   "Example (using 1 April 2028 as the first day of the month)
 *    You check if in the last 12 months (from 31 March 2027 up to and including 1 April 2028) you've
 *    imported CBAM goods into the UK."
 * So for check date D the window runs from (D minus 12 months) minus 1 day to D, both days included.
 * Imports before 1 January 2027 never count, so `countFrom` is the later of `start` and 1 Jan 2027.
 *
 * TODO(HMRC): Finance Act 2026 Sch 17 para 2(2)(a) says "during the preceding 12 months" and the
 * Policy summary says "look back over the preceding 12-month period"; neither defines the end days.
 * This follows the worked example (Orion's decision); revisit if HMRC publishes a different rule.
 * @param {string} checkDate a first of the month
 * @returns {{ start: string, end: string, countFrom: string }}
 */
export function lookbackWindow(checkDate) {
  if (!isFirstOfMonth(checkDate)) throw new RangeError("The look-back test runs on the first day of a month");
  const start = addDays(addMonthsToFirst(checkDate, -12), -1);
  return { start, end: checkDate, countFrom: start < START_DATE ? START_DATE : start };
}

// ---------------------------------------------------------------------------------------------
// Money

/**
 * Parses an amount in pounds ("£12,345.67", "12345", "12345.5") into integer pence. Returns null for
 * anything else, including negatives and more than 2 decimal places.
 * @param {unknown} input
 */
export function parsePounds(input) {
  if (typeof input === "number") return Number.isFinite(input) && input >= 0 ? Math.round(input * 100) : null;
  if (typeof input !== "string") return null;
  const raw = input.trim().replace(/^£\s*/, "");
  // Commas only as thousands separators in groups of three ("1,234,567"): "1234,567" or "12,34" could be
  // a decimal comma, so they're rejected rather than guessed.
  if (raw.includes(",") && !/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw)) return null;
  const t = raw.replace(/,/g, "");
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "0").padEnd(2, "0"));
}

/** 5000000 → "£50,000.00" @param {number} pence */
export const formatPounds = (pence) =>
  `£${(Math.trunc(pence) / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// ---------------------------------------------------------------------------------------------
// Commodity codes

/**
 * @typedef {object} GoodsFile  The shape of src/cbam/data/cbam-goods.json.
 * @property {{ checked: string, collectionUrl: string }} source
 * @property {Array<{ code: string, codeAsListed: string, description: string, sector: string, exceptions: string | null, sourceUrl: string }>} goods
 * @property {Array<{ codeAsListed: string, description: string, sector: string, sourceUrl: string, withinCode: string, withinInferred: boolean }>} goodsNotLiable
 */

/**
 * @typedef {object} Good
 * @property {string} code   digits only, as HMRC lists it (2, 4, 6 or 8 digits)
 * @property {string} codeAsListed
 * @property {string} description
 * @property {string} sector
 * @property {string} sourceUrl
 */

/**
 * @typedef {object} Exception
 * @property {string} code        digits of the excepted code, e.g. "720221"
 * @property {string} withinCode  the listed code it is carved out of, e.g. "72"
 * @property {boolean} inferred   true when HMRC's row doesn't name the parent (Vega attached "Except 7204" to chapter 72)
 * @property {string} codeAsListed
 * @property {string} description
 * @property {string} sector
 * @property {string} sourceUrl
 */

/** @typedef {{ checked: string, listUrl: string, goods: Good[], exceptions: Exception[] }} GoodsIndex */

/**
 * Builds the lookup from the goods file.
 * HMRC (sector pages): "Goods in scope of the tax in this list include: the heading; sub-headings
 * that are under the heading." and "Where products in CBAM sectors are not in scope of the tax,
 * they're listed starting with the word 'Except'."
 * @param {GoodsFile} data
 * @returns {GoodsIndex}
 */
export function buildGoodsIndex(data) {
  const goods = data.goods.map((g) => ({
    code: g.code.replace(/\D/g, ""),
    codeAsListed: g.codeAsListed,
    description: g.description,
    sector: g.sector,
    sourceUrl: g.sourceUrl,
  }));
  const exceptions = data.goodsNotLiable.map((e) => {
    // "Except 7202 21 within 72", "Except: 7202 80 within 72", "Except 7204" → "720221", "720280", "7204"
    const code = e.codeAsListed.replace(/^Except:?\s*/i, "").replace(/\s+within\s+.*$/i, "").replace(/\D/g, "");
    if (!code) throw new Error(`Can't read the code in "${e.codeAsListed}"`);
    return {
      code,
      withinCode: e.withinCode.replace(/\D/g, ""),
      inferred: Boolean(e.withinInferred),
      codeAsListed: e.codeAsListed,
      description: e.description,
      sector: e.sector,
      sourceUrl: e.sourceUrl,
    };
  });
  return { checked: data.source.checked, listUrl: data.source.collectionUrl, goods, exceptions };
}

/** Strips spaces, dots and dashes. Returns 4–10 digits, or null. @param {unknown} input */
export function normaliseCode(input) {
  if (typeof input !== "string" && typeof input !== "number") return null;
  const digits = String(input).replace(/[\s.\-]/g, "");
  return /^\d{4,10}$/.test(digits) ? digits : null;
}

/**
 * @typedef {object} CodeResult
 * @property {"in_scope" | "excepted" | "check_full_code" | "not_listed" | "invalid"} status
 *   in_scope: on HMRC's list (the code is, or falls under, a listed heading/sub-heading) and not under an "Except" row.
 *   excepted: falls under an "Except" row.
 *   check_full_code: some codes under what was entered are in scope and some are not, so a longer code is needed.
 *   not_listed: not on HMRC's CBAM goods list (as of `checked`).
 * @property {string | null} code      the digits checked
 * @property {Good | null} good        the listed row it falls under (longest match)
 * @property {Exception | null} exception  the "Except" row it falls under
 * @property {string[]} related        for check_full_code: the listed or excepted codes under what was entered
 * @property {string} checked          the date the list was copied from GOV.UK
 */

/**
 * Matches a commodity code against HMRC's list by prefix.
 * HMRC's examples: "7601 1090 00 is not listed but is in scope for CBAM, as it falls under 7601."
 * (aluminium page) and "7201 1011 10 is not listed but is in scope for CBAM, as it falls under 72."
 * (iron and steel page). Exceptions are rows like "Except 7202 21 within 72".
 * @param {unknown} input
 * @param {GoodsIndex} index
 * @returns {CodeResult}
 */
export function checkCode(input, index) {
  const code = normaliseCode(input);
  const base = { code, good: null, exception: null, related: [], checked: index.checked };
  if (!code) return { ...base, status: "invalid" };
  const good = index.goods.filter((g) => code.startsWith(g.code)).sort((a, b) => b.code.length - a.code.length)[0] ?? null;
  const exception = index.exceptions.filter((e) => code.startsWith(e.code)).sort((a, b) => b.code.length - a.code.length)[0] ?? null;
  if (exception) return { ...base, status: "excepted", good, exception };
  if (good) {
    // e.g. "7202" is under chapter 72, but 7202 21, 7202 30 … are excepted: the full code decides.
    const under = index.exceptions.filter((e) => e.code.startsWith(code) && e.code !== code);
    if (under.length) return { ...base, status: "check_full_code", good, related: under.map((e) => e.code) };
    return { ...base, status: "in_scope", good };
  }
  // e.g. "2523": 2523 10, 2523 21 … are listed but 2523 itself is not.
  const under = index.goods.filter((g) => g.code.startsWith(code));
  if (under.length) return { ...base, status: "check_full_code", related: under.map((g) => g.code) };
  return { ...base, status: "not_listed" };
}

// ---------------------------------------------------------------------------------------------
// Origin

/**
 * HMRC (EXCLUSIONS_URL): "Any goods originating from the EU, EEA or Switzerland being imported to the
 * UK do not count towards the £50,000 CBAM registration threshold. Any goods being moved through the
 * EU, EEA or Switzerland to the UK will count towards your £50,000 registration threshold."
 * HMRC's CBAM pages don't list the countries (open-questions.md). The list below is GOV.UK's own
 * "Countries in the EU and EEA" page (EU_EEA_URL, opened 4 Dec 2026): "The EU countries are: Austria,
 * Belgium, Bulgaria, Croatia, Republic of Cyprus, Czechia, Denmark, Estonia, Finland, France, Germany,
 * Greece, Hungary, Ireland, Italy, Latvia, Lithuania, Luxembourg, Malta, Netherlands, Poland, Portugal,
 * Romania, Slovakia, Slovenia, Spain and Sweden." "The EEA includes EU countries and also Iceland,
 * Liechtenstein and Norway." plus Switzerland.
 * TODO(HMRC): the exemption is draft law ("disregard any CBAM good if the place of origin of the good
 * is an EEA state or Switzerland", subject to Parliament, retrospective once enacted). Re-check the
 * enacted definition of "EEA state".
 */
export const EU_EEA_CH = Object.freeze({
  AT: "Austria", BE: "Belgium", BG: "Bulgaria", HR: "Croatia", CY: "Cyprus", CZ: "Czechia", DK: "Denmark",
  EE: "Estonia", FI: "Finland", FR: "France", DE: "Germany", GR: "Greece", HU: "Hungary", IE: "Ireland",
  IT: "Italy", LV: "Latvia", LT: "Lithuania", LU: "Luxembourg", MT: "Malta", NL: "Netherlands", PL: "Poland",
  PT: "Portugal", RO: "Romania", SK: "Slovakia", SI: "Slovenia", ES: "Spain", SE: "Sweden",
  IS: "Iceland", LI: "Liechtenstein", NO: "Norway",
  CH: "Switzerland",
});

/**
 * HMRC (EXCLUSIONS_URL): "If you import CBAM goods of UK origin, they're exempt from CBAM even when
 * released into free circulation. They will not contribute towards the registration threshold."
 * XI is the customs code for Northern Ireland, which is part of the UK.
 * TODO(HMRC): Northern Ireland movements may have their own CBAM rules; none are applied here.
 */
const UK_CODES = new Set(["GB", "XI"]);

/**
 * Every ISO 3166-1 alpha-2 code in data/countries.json (its `source` block cites the list). A test checks
 * the two stay the same. Only these codes, XI and the aliases below count as a country of origin.
 */
export const ISO_ALPHA2 = Object.freeze(new Set((
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ " +
  "BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM " +
  "DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS " +
  "GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN " +
  "KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ " +
  "MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM " +
  "PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV " +
  "SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI " +
  "VN VU WF WS YE YT ZA ZM ZW"
).split(" ")));

/**
 * Codes people use that aren't the ISO code:
 *   UK → GB: the common short form for the United Kingdom.
 *   EL → GR: the EU uses EL for Greece. Eurostat, "Glossary: Country codes"
 *   (https://ec.europa.eu/eurostat/statistics-explained/index.php/Glossary:Country_codes): "the two-letter
 *   ISO code is used (ISO 3166 alpha-2) except for Greece for which the abbreviation EL has to be used".
 * "EU" is not a country, so it isn't accepted: goods need a single country of origin.
 */
const CODE_ALIASES = Object.freeze(/** @type {Record<string, string>} */ ({ UK: "GB", EL: "GR" }));

/** @type {Map<string, string>} */
const ORIGIN_BY_NAME = new Map([
  ...Object.entries(EU_EEA_CH).map(([k, v]) => /** @type {[string, string]} */ ([v.toLowerCase(), k])),
  ["republic of cyprus", "CY"], ["united kingdom", "GB"], ["great britain", "GB"],
  ["northern ireland", "XI"], ["england", "GB"], ["scotland", "GB"], ["wales", "GB"],
  ["holland", "NL"], ["the netherlands", "NL"], ["czech republic", "CZ"], ["slovak republic", "SK"],
  ["republic of ireland", "IE"],
]);

/**
 * Reads an origin entered as a known 2-letter code (ISO_ALPHA2, XI, or UK and EL from CODE_ALIASES) or,
 * for the EU/EEA/Swiss and UK countries, an English name. Returns the upper-case code, or null for
 * anything else: "EU", "Europe", made-up codes like "ZZ". The page reads every other country name with
 * countries.js and stores the code, so rows reach this function as codes.
 * @param {unknown} input
 */
export function normaliseOrigin(input) {
  if (typeof input !== "string") return null;
  const t = input.trim();
  if (/^[A-Za-z]{2}$/.test(t)) {
    const up = t.toUpperCase();
    const code = CODE_ALIASES[up] ?? up;
    return ISO_ALPHA2.has(code) || code === "XI" ? code : null;
  }
  return ORIGIN_BY_NAME.get(t.toLowerCase().replace(/\s+/g, " ")) ?? null;
}

// ---------------------------------------------------------------------------------------------
// Counting rules

/**
 * Procedures the import log offers.
 *   normal: released into free circulation in the UK.
 *   temporary_or_special: temporary admission with full relief from customs duties, or a special
 *   customs procedure, not (yet) released into free circulation with duty due.
 * HMRC (EXCLUSIONS_URL), temporary admission: "the value of these goods will not count towards the
 * registration threshold if they have received full relief from customs duties"; special procedures:
 * "they are not in scope of CBAM unless they are then discharged (released) into free circulation in
 * the UK market and customs duties are due." When that happens the user logs the release as a new
 * "normal" row on its date.
 */
export const PROCEDURES = /** @type {const} */ (["normal", "temporary_or_special"]);

/**
 * @typedef {object} ImportRow
 * @property {string} date        tax-point date, ISO
 * @property {string} code        commodity code
 * @property {number} valuePence  the value you enter, in pence
 * @property {string} [origin]    country of origin
 * @property {string} [procedure] one of PROCEDURES (missing = "normal")
 */

/**
 * Why a row does or doesn't count. `excludedBy` stops a row counting; `warnings` don't.
 * TODO(HMRC): EXCLUSIONS_URL also lists returned goods relief and goods "for private use" as not
 * contributing; the MVP's log has no field for either, so they are not applied (spec, section 2).
 */
export const REASONS = Object.freeze({
  invalid_date: "Enter the tax-point date as YYYY-MM-DD or DD/MM/YYYY.",
  before_start: "Imported before 1 January 2027. HMRC: \"Do not include the value of CBAM goods that you imported into the UK before 1 January 2027.\"",
  invalid_value: "Enter the value in pounds, for example 12500.00.",
  code_invalid: "Enter a commodity code of 4 to 10 digits.",
  code_not_listed: "This code is not on HMRC's CBAM goods list.",
  code_excepted: "HMRC lists this code with \"Except\", so it is not a CBAM good.",
  code_check_full: "Some codes under this one are CBAM goods and some are not. Enter the full 8 or 10-digit code.",
  origin_eu_eea_ch: "Goods originating from the EU, EEA or Switzerland do not count towards the £50,000 threshold.",
  origin_uk: "Goods of UK origin do not count towards the threshold.",
  procedure_relief: "Goods under temporary admission with full relief, or a special procedure, don't count until released into free circulation with customs duty due.",
  procedure_unknown: "Choose the procedure: normal, or temporary admission / special procedure.",
  origin_missing: "Enter the country of origin as a 2-letter code, for example DE. The row doesn't count until it has one.",
  origin_unknown: "Enter the country of origin as a 2-letter code, for example DE. The row doesn't count until it's recognised.",
  inferred_exception: "HMRC's \"Except 7204\" row does not say which code it sits under; it is treated as part of chapter 72.",
});

/** @typedef {keyof typeof REASONS} Reason */

/**
 * @typedef {object} RowResult
 * @property {boolean} counts
 * @property {Reason[]} excludedBy
 * @property {Reason[]} warnings
 * @property {CodeResult} codeResult
 * @property {string | null} date        the parsed ISO date
 * @property {number | null} valuePence
 * @property {string | null} origin
 */

/**
 * Decides whether one logged import counts towards the threshold. Every rule found is checked, so the
 * page can show all the reasons at once.
 * @param {ImportRow} row
 * @param {GoodsIndex} index
 * @returns {RowResult}
 */
export function classifyRow(row, index) {
  // A missing or malformed row is reported as not counting, never thrown.
  row = row && typeof row === "object" ? row : /** @type {ImportRow} */ ({});
  /** @type {Reason[]} */
  const excludedBy = [];
  /** @type {Reason[]} */
  const warnings = [];

  const date = parseDate(row.date);
  if (!date) excludedBy.push("invalid_date");
  else if (date < START_DATE) excludedBy.push("before_start");

  const valuePence = Number.isSafeInteger(row.valuePence) && row.valuePence >= 0 ? row.valuePence : null;
  if (valuePence === null) excludedBy.push("invalid_value");

  const codeResult = checkCode(row.code, index);
  if (codeResult.status === "invalid") excludedBy.push("code_invalid");
  else if (codeResult.status === "not_listed") excludedBy.push("code_not_listed");
  else if (codeResult.status === "excepted") {
    excludedBy.push("code_excepted");
    if (codeResult.exception?.inferred) warnings.push("inferred_exception");
  } else if (codeResult.status === "check_full_code") excludedBy.push("code_check_full");

  const originRaw = typeof row.origin === "string" ? row.origin.trim() : "";
  const origin = originRaw ? normaliseOrigin(originRaw) : null;
  if (!originRaw) excludedBy.push("origin_missing");
  else if (!origin) excludedBy.push("origin_unknown");
  else if (origin in EU_EEA_CH) excludedBy.push("origin_eu_eea_ch");
  else if (UK_CODES.has(origin)) excludedBy.push("origin_uk");

  // Case and spaces don't matter ("Normal"); missing means normal, as the ImportRow type says.
  const procedure = typeof row.procedure === "string" ? row.procedure.trim().toLowerCase() || "normal" : row.procedure == null ? "normal" : "";
  if (procedure === "temporary_or_special") excludedBy.push("procedure_relief");
  else if (procedure !== "normal") excludedBy.push("procedure_unknown");

  return { counts: excludedBy.length === 0, excludedBy, warnings, codeResult, date, valuePence, origin };
}

// ---------------------------------------------------------------------------------------------
// Look-back test

/**
 * @typedef {object} MonthlyCheck
 * @property {string} checkDate   the first of the month
 * @property {string} windowStart per HMRC's worked example
 * @property {string} windowEnd   the check date itself, included
 * @property {number} totalPence  counting imports dated windowStart..windowEnd (and on/after 1 Jan 2027)
 * @property {number} rowCount    how many rows make up the total
 * @property {boolean} reached    total ≥ £50,000
 * @property {string | null} reachedOn  the first date inside this window on which the running total
 *   (adding imports in date order from the window start) reached £50,000
 */

/**
 * The look-back test for every first of the month from January 2027 up to `to`.
 * HMRC (WORK_OUT_URL): "From 1 January 2027, on the first day of each month, check whether you've
 * imported £50,000 or more of CBAM goods into the UK in the previous 12 months. If you have, you may
 * be liable to register for CBAM from the date your imports met the £50,000 registration threshold."
 * Worked example: imports on "5 May 2027, 3 June 2027 and 1 January 2028. The total value of those
 * CBAM goods on 1 January 2028 is £70,000." `reachedOn` is that "date your imports met the £50,000
 * registration threshold" (worded for users as the date the rolling total reached £50,000).
 * @param {ImportRow[]} rows
 * @param {GoodsIndex} index
 * @param {string} to  last date to check up to (e.g. today)
 * @returns {MonthlyCheck[]}
 */
export function monthlyChecks(rows, index, to) {
  const counted = rows
    .map((r) => classifyRow(r, index))
    .filter((r) => r.counts)
    .map((r) => ({ date: /** @type {string} */ (r.date), pence: /** @type {number} */ (r.valuePence) }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  return checkDates(to).map((checkDate) => {
    const { start, end, countFrom } = lookbackWindow(checkDate);
    let total = 0;
    let rowCount = 0;
    /** @type {string | null} */
    let reachedOn = null;
    for (const r of counted) {
      if (r.date < countFrom) continue;
      if (r.date > end) break;
      total += r.pence;
      rowCount++;
      if (reachedOn === null && total >= THRESHOLD_PENCE) reachedOn = r.date;
    }
    return { checkDate, windowStart: start, windowEnd: end, totalPence: total, rowCount, reached: total >= THRESHOLD_PENCE, reachedOn };
  });
}

/**
 * The first monthly check whose total reached £50,000, or null.
 * @param {MonthlyCheck[]} checks
 * @returns {{ checkDate: string, reachedOn: string, totalPence: number } | null}
 */
export function firstReached(checks) {
  const c = checks.find((x) => x.reached);
  return c && c.reachedOn ? { checkDate: c.checkDate, reachedOn: c.reachedOn, totalPence: c.totalPence } : null;
}

// ---------------------------------------------------------------------------------------------
// Forward test

/**
 * HMRC (WORK_OUT_URL): "You must register if you expect to import CBAM goods into the UK worth
 * £50,000 or more within the next 30 days." "This applies on or after 1 January 2027."
 * Example: "On 1 January 2027 you know that you'll be importing CBAM goods into the UK worth £60,000.
 * You'll be importing these goods on 14 January 2027. This means that you'll be liable to register
 * for the tax on 1 January 2027." So the date is the day of the expectation (`onDate`).
 * The user enters only CBAM goods that would count (same exclusions as the log).
 * @param {string} onDate        the day the user expects the imports (usually today)
 * @param {number} expectedPence expected counting imports in the next 30 days
 * @returns {{ applies: boolean, reached: boolean, date: string | null }}
 */
export function forwardTest(onDate, expectedPence) {
  if (!isISODate(onDate)) throw new RangeError("forwardTest needs an ISO date");
  const applies = onDate >= START_DATE;
  const reached = applies && Number.isFinite(expectedPence) && expectedPence >= THRESHOLD_PENCE;
  return { applies, reached, date: reached ? onDate : null };
}

/**
 * The earlier of the two tests' dates.
 * HMRC (WORK_OUT_URL): "When both conditions apply, you must use the earliest date on which you
 * become liable for CBAM as your registration start date." Per the wording rule at the top, the page
 * shows this as the earliest date a test was met, with links, not as a registration or liability date.
 * @param {string | null | undefined} lookbackDate  firstReached(...).reachedOn
 * @param {string | null | undefined} forwardDate   forwardTest(...).date
 * @returns {{ date: string, test: "look_back" | "forward" | "both" } | null}
 */
export function earliestDate(lookbackDate, forwardDate) {
  if (!lookbackDate && !forwardDate) return null;
  if (lookbackDate && forwardDate) {
    if (lookbackDate === forwardDate) return { date: lookbackDate, test: "both" };
    return lookbackDate < forwardDate ? { date: lookbackDate, test: "look_back" } : { date: forwardDate, test: "forward" };
  }
  return lookbackDate ? { date: lookbackDate, test: "look_back" } : { date: /** @type {string} */ (forwardDate), test: "forward" };
}

/**
 * The sentence the page shows for the look-back result. Never says "liable".
 * @param {{ reachedOn: string } | null} first
 */
export function resultSentence(first) {
  if (!first) return "Based on what you entered, your rolling 12-month total has not reached £50,000.";
  return `Based on what you entered, your total reached £50,000 on ${formatLongDate(first.reachedOn)}.`;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "2028-01-01" → "1 January 2028" @param {string} iso */
export const formatLongDate = (iso) => `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
