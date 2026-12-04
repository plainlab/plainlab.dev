// @ts-check
// Where the calculator keeps its data: the browser's localStorage, under two keys, and nowhere else.
// If storage is blocked (some private windows, strict settings) or full, it keeps working from memory
// and reports `ok: false` so the page can warn. Everything read back is checked before it's used,
// because localStorage can be edited by hand or left over from another version.
import { isISODate } from "./calc.js?v=fd33e5d2";
import { MAX_VALUE_PENCE } from "./logic.js?v=8c2e6490";

export const KEYS = Object.freeze({ rows: "plainlab.cbam.rows.v1", records: "plainlab.cbam.records.v1" });

/**
 * @typedef {import("./logic.js").Row} Row
 * @typedef {import("./logic.js").CheckRecord} CheckRecord
 * @typedef {{ getItem(k: string): string | null, setItem(k: string, v: string): void, removeItem(k: string): void }} StorageLike
 * @typedef {object} Store
 * @property {() => Row[]} loadRows
 * @property {(rows: Row[]) => boolean} saveRows          false if it couldn't be written to the browser
 * @property {() => CheckRecord[]} loadRecords
 * @property {(records: CheckRecord[]) => boolean} saveRecords
 * @property {() => boolean} deleteAll                     removes both keys; false if storage refused
 * @property {() => boolean} blocked                       true once any read or write has failed
 */

const str = (/** @type {unknown} */ v, /** @type {number} */ max) => (typeof v === "string" ? v.slice(0, max) : "");
const isPence = (/** @type {unknown} */ v) => Number.isSafeInteger(v) && /** @type {number} */ (v) > 0 && /** @type {number} */ (v) <= MAX_VALUE_PENCE;

/**
 * A stored row, cleaned, or null if it can't be trusted.
 * @param {unknown} v
 * @param {(code: string) => boolean} knownCountry
 * @returns {Row | null}
 */
export function cleanRow(v, knownCountry) {
  if (!v || typeof v !== "object") return null;
  const r = /** @type {Record<string, unknown>} */ (v);
  if (typeof r.id !== "string" || !r.id || r.id.length > 40) return null;
  if (typeof r.date !== "string" || !isISODate(r.date)) return null;
  if (typeof r.code !== "string" || !/^\d{8,10}$/.test(r.code)) return null;
  if (!isPence(r.valuePence)) return null;
  if (typeof r.origin !== "string" || !knownCountry(r.origin)) return null;
  if (r.procedure !== "normal" && r.procedure !== "temporary_or_special") return null;
  const kg = typeof r.kg === "number" && Number.isFinite(r.kg) && r.kg >= 0 && r.kg < 1e9 ? r.kg : null;
  /** @type {Row} */
  const row = {
    id: r.id, date: r.date, code: r.code, desc: str(r.desc, 200), valuePence: /** @type {number} */ (r.valuePence), kg,
    origin: r.origin, procedure: r.procedure, notes: str(r.notes, 300),
  };
  if (r.sample === true) row.sample = true;
  return row;
}

/**
 * A stored record, cleaned, or null.
 * @param {unknown} v
 * @returns {CheckRecord | null}
 */
export function cleanRecord(v) {
  if (!v || typeof v !== "object") return null;
  const r = /** @type {Record<string, unknown>} */ (v);
  if (typeof r.id !== "string" || !r.id || r.id.length > 40) return null;
  if (typeof r.savedAt !== "string" || Number.isNaN(Date.parse(r.savedAt))) return null;
  if (typeof r.asOf !== "string" || !isISODate(r.asOf)) return null;
  if (!Number.isSafeInteger(r.totalPence) || /** @type {number} */ (r.totalPence) < 0) return null;
  const date = (/** @type {unknown} */ d) => (typeof d === "string" && isISODate(d) ? d : null);
  const count = (/** @type {unknown} */ n) => (Number.isSafeInteger(n) && /** @type {number} */ (n) >= 0 ? /** @type {number} */ (n) : 0);
  const f = r.fwd && typeof r.fwd === "object" ? /** @type {Record<string, unknown>} */ (r.fwd) : null;
  const fwd = f && isPence(f.amountPence) && date(f.from)
    ? { amountPence: /** @type {number} */ (f.amountPence), from: /** @type {string} */ (date(f.from)), reached: f.reached === true, date: date(f.date) }
    : null;
  return {
    id: r.id, savedAt: r.savedAt, asOf: r.asOf, checkDate: date(r.checkDate), totalPence: /** @type {number} */ (r.totalPence),
    reached: r.reached === true, first: date(r.first), rowCount: count(r.rowCount), countingCount: count(r.countingCount), fwd,
  };
}

/**
 * @param {StorageLike | null | undefined} storage  usually window.localStorage (reading it can itself throw)
 * @param {(code: string) => boolean} knownCountry
 * @returns {Store}
 */
export function createStore(storage, knownCountry) {
  let failed = !storage;
  /** @type {Record<string, unknown[]>} */
  const memory = {};

  /** @param {string} key @returns {unknown[]} */
  function read(key) {
    if (key in memory) return memory[key];
    if (!storage) return [];
    try {
      const raw = storage.getItem(key);
      const v = raw ? JSON.parse(raw) : [];
      return Array.isArray(v) ? v : [];
    } catch {
      failed = true;
      return [];
    }
  }
  /** @param {string} key @param {unknown[]} value */
  function write(key, value) {
    memory[key] = value;
    if (!storage) return false;
    try {
      storage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      failed = true;
      return false;
    }
  }
  /** @template T @param {unknown[]} list @param {(v: unknown) => T | null} clean @returns {T[]} */
  const keep = (list, clean) => list.map(clean).filter(/** @returns {x is T} */ (x) => x !== null);

  return {
    loadRows: () => keep(read(KEYS.rows), (v) => cleanRow(v, knownCountry)),
    saveRows: (rows) => write(KEYS.rows, rows),
    loadRecords: () => keep(read(KEYS.records), cleanRecord),
    saveRecords: (records) => write(KEYS.records, records),
    deleteAll() {
      memory[KEYS.rows] = [];
      memory[KEYS.records] = [];
      if (!storage) return false;
      try {
        storage.removeItem(KEYS.rows);
        storage.removeItem(KEYS.records);
        return true;
      } catch {
        failed = true;
        return false;
      }
    },
    blocked: () => failed,
  };
}
