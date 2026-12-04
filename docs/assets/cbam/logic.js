// @ts-check
// Page logic for plainlab.dev/cbam/calculator/: everything the page shows that can be worked out
// without the DOM. It turns the rules in calc.js into the words and figures in Iris's flows.md, so
// they can be tested in Node. Money is integer pence; dates are ISO "YYYY-MM-DD".
//
// Wording rule (Orion, 4 Dec 2026): results say "Based on what you entered, your total reached
// £50,000 on <date>". Never "you are liable", no liability date and no first-return date. "Liable"
// and "must" only appear inside quoted HMRC rules that link to HMRC.
import {
  EXCLUSIONS_URL,
  START_DATE,
  THRESHOLD_PENCE,
  WORK_OUT_URL,
  addDays,
  checkCode,
  classifyRow,
  earliestDate,
  firstReached,
  forwardTest,
  formatLongDate,
  isISODate,
  monthStart,
  monthlyChecks,
  normaliseCode,
  parsePounds,
  resultSentence,
} from "./calc.js?v=fd33e5d2";

export const GOODS_URL = "https://www.gov.uk/government/publications/check-which-goods-are-in-scope-of-carbon-border-adjustment-mechanism-cbam";
export const RECORDS_URL = "https://www.gov.uk/guidance/keeping-records-for-carbon-border-adjustment-mechanism-cbam";
export const COLLECTION_URL = "https://www.gov.uk/government/collections/check-if-youll-need-to-register-for-carbon-border-adjustment-mechanism-cbam";
export const TARIFF_URL = "https://www.trade-tariff.service.gov.uk/find_commodity";
/** The largest value one row may hold: £1 billion, in pence. */
export const MAX_VALUE_PENCE = 100_000_000_000;

/**
 * @typedef {import("./calc.js").GoodsIndex} GoodsIndex
 * @typedef {import("./calc.js").MonthlyCheck} MonthlyCheck
 * @typedef {import("./countries.js").Countries} Countries
 * @typedef {"normal" | "temporary_or_special"} Procedure
 * @typedef {object} Row  one import as the page stores it
 * @property {string} id
 * @property {string} date        tax-point date, ISO
 * @property {string} code        8 to 10 digits
 * @property {string} desc
 * @property {number} valuePence  the value you enter, in pence, above 0
 * @property {number | null} kg
 * @property {string} origin      country code (ISO 3166-1 alpha-2, or XI)
 * @property {Procedure} procedure
 * @property {string} notes
 * @property {boolean} [sample]
 * @typedef {{ text: string, url: string }} Reason
 */

// ---------------------------------------------------------------------------------------------
// Formatting

const GBP0 = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", minimumFractionDigits: 0, maximumFractionDigits: 0 });
const GBP2 = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** 980000 → "£9,800"; 980050 → "£9,800.50" @param {number} pence */
export const money = (pence) => (pence % 100 === 0 ? GBP0.format(pence / 100) : GBP2.format(pence / 100));
export const THRESHOLD_LABEL = money(THRESHOLD_PENCE);

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2027-02-09" → "9 February 2027" */
export const longDate = formatLongDate;
/** "2027-02-09" → "9 Feb 2027" @param {string} iso */
export const shortDate = (iso) => `${+iso.slice(8, 10)} ${SHORT_MONTHS[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
/** "73181590" → "7318 15 90" @param {string} code */
export const groupCode = (code) => [code.slice(0, 4), code.slice(4, 6), code.slice(6, 8), code.slice(8, 10)].filter(Boolean).join(" ");
/** @param {number} n @param {string} one @param {string} [many] */
export const plural = (n, one, many) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many ?? one + "s"}`;
/** The local calendar date (the user's day, not UTC). @param {Date} [d] */
export function todayIso(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/** "12 kg" with thousands separators @param {number} kg */
export const kgText = (kg) => `${kg.toLocaleString("en-GB", { maximumFractionDigits: 3 })} kg`;

// ---------------------------------------------------------------------------------------------
// Reading what people type

/** Pounds in any of "9800", "9,800.50", "£9 800" → pence above 0 and at most £1bn, or null. @param {unknown} text */
export function parseMoney(text) {
  if (typeof text !== "string" && typeof text !== "number") return null;
  const pence = parsePounds(String(text).replace(/\s+/g, ""));
  return pence !== null && pence > 0 && pence <= MAX_VALUE_PENCE ? pence : null;
}

/** True when text is a plain amount over £1bn, so the error can say so. @param {unknown} text */
export function isOverMaxMoney(text) {
  const t = String(text ?? "").replace(/[\s,£]/g, "");
  return /^\d+(\.\d+)?$/.test(t) && Number(t) * 100 > MAX_VALUE_PENCE;
}

/** The error for an origin that isn't a known country, such as "EU", "Europe" or "ZZ" (Orion's wording). */
export const ORIGIN_ERROR = "Enter the country of origin as a 2-letter code, for example DE.";

/** Net kg, optional: "" → null; "1,900.5" → 1900.5; anything else → undefined (an error). @param {unknown} text */
export function parseKg(text) {
  const t = String(text ?? "").replace(/[\s,]/g, "");
  if (t === "") return null;
  if (!/^\d{1,9}(\.\d{1,3})?$/.test(t)) return undefined;
  return Number(t);
}

/** Accepts YYYY-MM-DD, YYYY-M-D, or day-first D/M/YYYY, D.M.YYYY, D-M-YYYY. @param {unknown} text */
export function parseDateText(text) {
  const t = String(text ?? "").trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  let iso = m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null;
  if (!m && (m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t))) iso = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  if (!iso || !isISODate(iso)) return null;
  return iso >= "1990-01-01" && iso <= "2100-12-31" ? iso : null;
}

/** "normal", "special", "temporary admission" … → a stored procedure, or null. @param {unknown} text @returns {Procedure | null} */
export function parseProcedure(text) {
  const t = String(text ?? "").trim().toLowerCase().replace(/[\s_-]+/g, " ");
  if (/^(normal|normal import|standard|free circulation)$/.test(t)) return "normal";
  if (/^(special|special procedure|temporary admission|temporary or special|temporary admission or special procedure)$/.test(t)) return "temporary_or_special";
  return null;
}

/** Digits of a commodity code with spaces, dots and dashes removed. @param {unknown} text */
const codeDigits = (text) => String(text ?? "").replace(/[\s.-]/g, "");

/**
 * Checks the add/edit form. Returns the stored row, or every error as [field, message] in page order.
 * @param {{ date: string, code: string, desc: string, value: string, kg: string, country: string, procedure: string, notes: string }} v
 * @param {Countries} countries
 * @returns {{ row: Omit<Row, "id"> } | { errors: Array<[string, string]> }}
 */
export function validateForm(v, countries) {
  /** @type {Array<[string, string]>} */
  const errors = [];
  if (!v.date) errors.push(["date", "Enter the tax-point date."]);
  else if (!isISODate(v.date) || !parseDateText(v.date)) errors.push(["date", "Enter a real date."]);
  const code = codeDigits(v.code);
  if (!code) errors.push(["code", "Enter the commodity code."]);
  else if (!/^\d+$/.test(code)) errors.push(["code", "Use digits only, like 7318 15 90."]);
  else if (code.length < 8 || code.length > 10) errors.push(["code", `Use 8 to 10 digits. You entered ${code.length}.`]);
  const valuePence = parseMoney(v.value);
  if (!String(v.value).trim()) errors.push(["value", "Enter the value in pounds."]);
  else if (valuePence === null && isOverMaxMoney(v.value)) errors.push(["value", "Enter an amount up to £1,000,000,000."]);
  else if (valuePence === null) errors.push(["value", "Enter an amount above £0, like 9800 or 9,800.50."]);
  const kg = parseKg(v.kg);
  if (kg === undefined) errors.push(["kg", "Enter the weight in kilograms, like 1900, or leave it empty."]);
  const origin = v.country ? countries.find(v.country) : null;
  if (!String(v.country ?? "").trim()) errors.push(["country", "Choose the country of origin."]);
  else if (!origin) errors.push(["country", ORIGIN_ERROR]);
  const procedure = parseProcedure(v.procedure) ?? "normal";
  if (errors.length) return { errors };
  return {
    row: {
      date: v.date, code, desc: v.desc.trim().slice(0, 200), valuePence: /** @type {number} */ (valuePence),
      kg: /** @type {number | null} */ (kg), origin: /** @type {string} */ (origin), procedure, notes: v.notes.trim().slice(0, 300),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Does a row count, and why not

/**
 * The reasons a row doesn't count, in Iris's words, each with the HMRC page that states the rule.
 * @param {{ date: string, code: string, valuePence: number, origin: string, procedure: string }} row
 * @param {GoodsIndex} index
 * @param {Countries} countries
 * @returns {{ counts: boolean, reasons: Reason[], warnings: Reason[] }}
 */
export function describeRow(row, index, countries) {
  const r = classifyRow(row, index);
  /** @type {Reason[]} */
  const reasons = [];
  /** @type {Reason[]} */
  const warnings = [];
  const cr = r.codeResult;
  for (const why of r.excludedBy) {
    if (why === "before_start") reasons.push({ text: "dated before 1 January 2027", url: WORK_OUT_URL });
    else if (why === "code_not_listed") reasons.push({ text: "commodity code isn't on HMRC's CBAM goods list", url: GOODS_URL });
    else if (why === "code_excepted" && cr.exception) {
      const e = cr.exception;
      reasons.push({ text: `commodity code is an exception on HMRC's list (${e.codeAsListed.replace(/^Except:/, "Except").replace(/ within .*$/, "")}: ${e.description.toLowerCase()})`, url: e.sourceUrl });
    } else if (why === "code_check_full") reasons.push({ text: "commodity code isn't specific enough to check against HMRC's list", url: GOODS_URL });
    else if (why === "origin_eu_eea_ch") {
      const g = countries.group(row.origin);
      const name = countries.name(row.origin);
      reasons.push({ text: g === "CH" ? "goods originate in Switzerland" : `goods originate in the ${g === "EEA" ? "EEA" : "EU"} (${name})`, url: EXCLUSIONS_URL });
    } else if (why === "origin_uk") reasons.push({ text: "goods are of UK origin", url: EXCLUSIONS_URL });
    else if (why === "procedure_relief") reasons.push({ text: "temporary admission or another special procedure", url: EXCLUSIONS_URL });
    else if (why === "invalid_date") reasons.push({ text: "the tax-point date isn't a real date", url: WORK_OUT_URL });
    else if (why === "invalid_value") reasons.push({ text: "the value isn't an amount in pounds", url: WORK_OUT_URL });
    else if (why === "code_invalid") reasons.push({ text: "the commodity code isn't 4 to 10 digits", url: GOODS_URL });
    else if (why === "procedure_unknown") reasons.push({ text: "the procedure isn't recognised", url: EXCLUSIONS_URL });
    else if (why === "origin_missing" || why === "origin_unknown") reasons.push({ text: why === "origin_missing" ? "no country of origin entered" : "the country of origin isn't recognised", url: EXCLUSIONS_URL });
  }
  if (r.warnings.includes("inferred_exception")) warnings.push(INFERRED_7204);
  return { counts: r.counts, reasons, warnings };
}

/** The warning shown wherever HMRC's "Except 7204" row decides a result (Orion's rule). */
export const INFERRED_7204 = {
  text: "HMRC's “Except 7204” row doesn't say which listed code it belongs to. We treat it as part of chapter 72 (iron and steel), so codes starting 7204 don't count. Check HMRC's iron and steel list before you rely on this.",
  url: `${GOODS_URL}/goods-within-the-iron-and-steel-sector`,
};

// ---------------------------------------------------------------------------------------------
// Commodity code check (the optional tool at the top of the page)

/**
 * @typedef {object} CodeView
 * @property {"in" | "out" | "partial" | "bad"} tone
 * @property {string} title
 * @property {string[]} body
 * @property {{ href: string, text: string } | null} link
 * @property {Reason | null} warning
 * @property {boolean} notListed  true when the "UK Integrated Online Tariff" help should show
 */

/** @param {string} sector "iron and steel" @param {string} url */
const sectorLink = (sector, url) => ({ href: url, text: `See HMRC's ${sector} goods list` });

/**
 * @param {string} raw what was typed
 * @param {GoodsIndex} index
 * @returns {CodeView}
 */
export function codeCheckView(raw, index) {
  const digits = codeDigits(raw);
  const none = { body: [], link: null, warning: null, notListed: false };
  if (!normaliseCode(raw)) {
    const title = !digits ? "Enter a commodity code to check." : !/^\d+$/.test(digits) ? "Use digits only. Spaces and dots are fine." : `Use 4 to 10 digits. You entered ${digits.length}.`;
    return { ...none, tone: "bad", title };
  }
  const r = checkCode(raw, index);
  const code = /** @type {string} */ (r.code);
  const g = groupCode(code);
  if (r.status === "in_scope" && r.good) {
    return {
      ...none, tone: "in", title: "On HMRC's CBAM goods list",
      body: [`${g} falls under ${r.good.codeAsListed}: ${r.good.description}. Sector: ${r.good.sector}.`, "A listed heading covers the sub-headings under it."],
      link: sectorLink(r.good.sector, r.good.sourceUrl),
    };
  }
  if (r.status === "excepted" && r.exception) {
    const e = r.exception;
    const under = r.good ? r.good.codeAsListed : e.withinCode;
    return {
      ...none, tone: "out", title: "Listed, but this code is an exception",
      body: [`${g} is under ${under} on HMRC's list, but HMRC lists it as an exception: “${e.codeAsListed.replace(/^Except:/, "Except")}, ${e.description.toLowerCase()}”. HMRC says products listed as ‘Except’ aren't in scope of the tax.`],
      link: sectorLink(e.sector, e.sourceUrl),
      warning: e.inferred ? INFERRED_7204 : null,
    };
  }
  if (r.status === "check_full_code") {
    const sample = r.related.slice(0, 4).map(groupCode).join(", ");
    if (r.good) {
      const ex = index.exceptions.filter((e) => r.related.includes(e.code));
      return {
        ...none, tone: "partial", title: "Add more digits to be sure",
        body: [`${g} is under ${r.good.codeAsListed} on HMRC's list, but some sub-headings are exceptions: ${ex.slice(0, 4).map((e) => `${groupCode(e.code)} (${e.description.toLowerCase()})`).join("; ")}${ex.length > 4 ? ` and ${ex.length - 4} more` : ""}.`, "Enter the full 8-digit code from your import record to check yours."],
        link: sectorLink(r.good.sector, r.good.sourceUrl),
        warning: ex.some((e) => e.inferred) ? INFERRED_7204 : null,
      };
    }
    const first = index.goods.find((x) => x.code === r.related[0]);
    return {
      ...none, tone: "partial", title: "Add more digits to be sure",
      body: [`Some goods under ${g} are on HMRC's list, such as ${sample}. Others may not be.`, "Enter the full 8-digit code from your import record to check yours."],
      link: first ? sectorLink(first.sector, first.sourceUrl) : null,
    };
  }
  return {
    ...none, tone: "out", title: "Not on HMRC's CBAM goods list",
    body: [`Not on HMRC's CBAM goods list (as of ${longDate(index.checked)}).`],
    notListed: true,
  };
}

// ---------------------------------------------------------------------------------------------
// The result (look-back test, as of a date) and the forward test

/**
 * @typedef {object} Forward
 * @property {number} amountPence
 * @property {string} from
 * @property {boolean} reached
 * @property {string | null} date  the day the forward test was met, or null
 */

/**
 * Checks the forward test fields and runs HMRC's 30-day test.
 * @param {string} amountText @param {string} fromText
 * @returns {{ errors: Array<[string, string]> } | { forward: Forward }}
 */
export function runForward(amountText, fromText) {
  /** @type {Array<[string, string]>} */
  const errors = [];
  const amountPence = parseMoney(amountText);
  if (!String(amountText).trim()) errors.push(["amount", "Enter the amount you expect to import, in pounds."]);
  else if (amountPence === null && isOverMaxMoney(amountText)) errors.push(["amount", "Enter an amount up to £1,000,000,000."]);
  else if (amountPence === null) errors.push(["amount", "Enter an amount above £0, like 60000."]);
  if (!isISODate(fromText)) errors.push(["from", "Enter the date the 30 days start on."]);
  else if (fromText < START_DATE) errors.push(["from", "HMRC's forward test applies on or after 1 January 2027. Choose a start date from 1 January 2027."]);
  if (errors.length) return { errors };
  const t = forwardTest(fromText, /** @type {number} */ (amountPence));
  return { forward: { amountPence: /** @type {number} */ (amountPence), from: fromText, reached: t.reached, date: t.date } };
}

/** The default start for the forward test: today, or 1 January 2027 if that is later. @param {string} today */
export const forwardDefault = (today) => (today < START_DATE ? START_DATE : today);

/**
 * @typedef {object} Result
 * @property {number} rowCount
 * @property {number} countingCount
 * @property {string} asOf             the date asked for
 * @property {boolean} beforeStart     asOf is before 1 January 2027: no monthly check yet
 * @property {MonthlyCheck | null} check  the latest monthly check on or before asOf
 * @property {MonthlyCheck[]} checks   every monthly check from 1 January 2027 to asOf
 * @property {{ checkDate: string, reachedOn: string, totalPence: number } | null} first
 * @property {string | null} sentence  the verdict in the required wording (null with no rows)
 * @property {number} shortfallPence   how far the latest check is below £50,000 (0 if at or above)
 * @property {{ date: string, test: "look_back" | "forward" | "both" } | null} earliest  when both tests are met
 * @property {{ count: number, pence: number }} needsFullCode  rows left out because their commodity code
 *   needs the full code (Rigel's minor 9): shown so a short code never drops out of the total silently
 */

/**
 * Everything the result card, monthly table, record and print summary need.
 * @param {Array<{ date: string, code: string, valuePence: number, origin: string, procedure: string }>} rows
 * @param {GoodsIndex} index
 * @param {string} asOf
 * @param {Forward | null} [forward]
 * @returns {Result}
 */
export function computeResult(rows, index, asOf, forward = null) {
  const classified = rows.map((r) => classifyRow(r, index));
  const countingCount = classified.filter((c) => c.counts).length;
  const needsFullCode = { count: 0, pence: 0 };
  // Only rows that a full code could make count: the short code is the sole reason (origin, date and
  // procedure all pass), and the row is dated on or before the as-of date (Rigel N-2).
  for (const c of classified) {
    if (c.excludedBy.length !== 1 || c.excludedBy[0] !== "code_check_full") continue;
    if (!c.date || c.date > asOf) continue;
    needsFullCode.count += 1;
    needsFullCode.pence += c.valuePence ?? 0;
  }
  const beforeStart = asOf < START_DATE;
  const checks = beforeStart ? [] : monthlyChecks(rows, index, asOf);
  const check = checks.at(-1) ?? null;
  const first = firstReached(checks);
  /** @type {string | null} */
  let sentence = null;
  if (rows.length) {
    if (first) sentence = resultSentence(first);
    else if (!countingCount) sentence = "Based on what you entered, none of your imports count yet.";
    else sentence = `Based on what you entered, your total hasn't reached ${THRESHOLD_LABEL}.`;
  }
  const earliest = first && forward?.reached ? earliestDate(first.reachedOn, forward.date) : null;
  return {
    rowCount: rows.length, countingCount, asOf, beforeStart, check, checks, first, sentence,
    shortfallPence: check ? Math.max(0, THRESHOLD_PENCE - check.totalPence) : THRESHOLD_PENCE,
    earliest, needsFullCode,
  };
}

/** "1 import worth £9,800 is left out because …", or null when none is. @param {Result} r */
export function needsFullCodeText(r) {
  const n = r.needsFullCode.count;
  if (!n) return null;
  return `${n === 1 ? "1 import" : `${n} imports`} worth ${money(r.needsFullCode.pence)} ${n === 1 ? "is" : "are"} left out because ` +
    `${n === 1 ? "its commodity code needs" : "their commodity codes need"} the full 8 or 10 digits. Edit ${n === 1 ? "that row" : "those rows"} to check ${n === 1 ? "it" : "them"}.`;
}

/** The first day that counts toward a check's total (never before 1 January 2027). @param {MonthlyCheck} c */
export const countFrom = (c) => (c.windowStart < START_DATE ? START_DATE : c.windowStart);

/** True when asOf isn't itself a check date, so the card names the check it shows. @param {Result} r */
export const asOfIsNotCheckDate = (r) => Boolean(r.check && r.check.checkDate !== r.asOf);

/** @param {string} asOf */
export const latestCheckDate = (asOf) => monthStart(asOf);
export { addDays };

// ---------------------------------------------------------------------------------------------
// Recorded checks

/**
 * @typedef {object} CheckRecord  a snapshot: later edits to rows don't change it
 * @property {string} id
 * @property {string} savedAt     ISO timestamp
 * @property {string} asOf        the date the check was run as of
 * @property {string | null} checkDate  the monthly check used (null before 2027)
 * @property {number} totalPence
 * @property {boolean} reached
 * @property {string | null} first     the date the total reached £50,000
 * @property {number} rowCount
 * @property {number} countingCount
 * @property {Forward | null} fwd
 */

/**
 * @param {Result} result @param {Forward | null} fwd @param {string} id @param {Date} now
 * @returns {CheckRecord}
 */
export function makeRecord(result, fwd, id, now) {
  return {
    id, savedAt: now.toISOString(), asOf: result.asOf, checkDate: result.check?.checkDate ?? null,
    totalPence: result.check?.totalPence ?? 0, reached: Boolean(result.check?.reached), first: result.first?.reachedOn ?? null,
    rowCount: result.rowCount, countingCount: result.countingCount, fwd: fwd ? { ...fwd } : null,
  };
}

/**
 * True once the user has recorded a full monthly check: a saved record with imports in it, made on or
 * after the first monthly check (1 January 2027), so it has a 12-month total. The page offers the
 * records vault only then (mvp-spec "Paywall rule").
 * @param {CheckRecord[]} records
 */
export const hasFullMonthlyCheck = (records) =>
  Array.isArray(records) && records.some((r) => Boolean(r && r.checkDate && r.rowCount > 0));

/** "£42,600, below £50,000" or "before the monthly checks start" @param {CheckRecord} r */
export function recordResultWords(r) {
  if (!r.checkDate) return "before the monthly checks start";
  return `${money(r.totalPence)}, ${r.reached ? `${THRESHOLD_LABEL} or more` : `below ${THRESHOLD_LABEL}`}`;
}

// ---------------------------------------------------------------------------------------------
// Fake sample data (every description says so)

/** @type {Array<[string, string, string, number, number, string, Procedure]>} */
const SAMPLE = [
  ["2026-11-18", "72104900", "Galvanised steel sheet (fake sample)", 18400, 21000, "TR", "normal"],
  ["2027-02-09", "73181590", "Hex bolts (fake sample)", 9800, 1900, "IN", "normal"],
  ["2027-03-22", "76042100", "Aluminium bars (fake sample)", 14200, 3600, "VN", "normal"],
  ["2027-04-12", "72085100", "Hot-rolled steel plate (fake sample)", 22000, 14000, "DE", "normal"],
  ["2027-06-03", "25232900", "Portland cement (fake sample)", 11500, 40000, "TR", "normal"],
  ["2027-09-14", "73181590", "Hex bolts (fake sample)", 16900, 3300, "IN", "normal"],
  ["2027-10-05", "31056000", "Phosphorus and potassium fertiliser (fake sample)", 7300, 9000, "EG", "normal"],
  ["2027-11-17", "84713000", "Office laptops (fake sample)", 3100, 120, "CN", "normal"],
  ["2027-12-02", "73269098", "Steel brackets, temporary admission (fake sample)", 6000, 2100, "TR", "temporary_or_special"],
  ["2028-02-20", "76011090", "Unwrought aluminium (fake sample)", 12000, 5200, "NO", "normal"],
];
export const SAMPLE_AS_OF = "2028-03-01";

/** @param {() => string} newId @returns {Row[]} */
export function sampleRows(newId) {
  return SAMPLE.map(([date, code, desc, pounds, kg, origin, procedure]) => ({
    id: newId(), date, code, desc, valuePence: pounds * 100, kg, origin, procedure, notes: "Sample data", sample: true,
  }));
}
