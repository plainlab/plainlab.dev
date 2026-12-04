// Input validation for landlords, properties and status changes. Every function returns either the
// cleaned value to store or field → message errors written for the person filling the form.

import { EMAIL_RE } from "../../../../server/waitlist";
import { addDays, parseUserDate, type ISODate } from "./dates";
import { findCouncil } from "./regions";

export const LET_STATUSES = ["let", "becoming_let", "not_let"] as const;
export type LetStatus = (typeof LET_STATUSES)[number];

/** In the order a property moves through them (MVP spec, "Status per property"). */
export const STATUSES = ["not_started", "landlord_registered", "agent_link_received", "property_registered", "record_complete"] as const;
export type Status = (typeof STATUSES)[number];

export const STATUS_LABELS: Record<Status, string> = {
  not_started: "Not started",
  landlord_registered: "Landlord registered",
  agent_link_received: "Agent link received",
  property_registered: "Property registered",
  record_complete: "Record complete",
};
export const LET_STATUS_LABELS: Record<LetStatus, string> = { let: "Let", becoming_let: "Becoming let", not_let: "Not let" };

export const statusRank = (s: Status) => STATUSES.indexOf(s);
export const isStatus = (v: unknown): v is Status => typeof v === "string" && (STATUSES as readonly string[]).includes(v);
export const isLetStatus = (v: unknown): v is LetStatus => typeof v === "string" && (LET_STATUSES as readonly string[]).includes(v);

// GOV.UK (letting agents guidance) gives the formats as L-XXXX-XXXX and P-XXXX-XXXX.
// TODO: GOV.UK does not say whether X is a digit or any letter/digit; letters and digits are accepted
// until a real number is seen.
export const LANDLORD_NUMBER_RE = /^L-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
export const PROPERTY_NUMBER_RE = /^P-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const POSTCODE_RE = /^([A-Z]{1,2}[0-9][A-Z0-9]?)([0-9][A-Z]{2})$/;

export type Errors = Record<string, string>;
export type Result<T> = { ok: true; value: T } | { ok: false; errors: Errors };
export type Input = Record<string, unknown>;

const str = (v: unknown): string =>
  typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim() : typeof v === "number" ? String(v) : "";
const oneLine = (v: unknown) => str(v).replace(/\s+/g, " ");

/** Upper-cases and removes spaces; returns null for empty, false when it is not the format. */
function regNumber(v: unknown, re: RegExp): string | null | false {
  const s = str(v).toUpperCase().replace(/\s+/g, "");
  if (!s) return null;
  return re.test(s) ? s : false;
}
export const normaliseLandlordNumber = (v: unknown) => regNumber(v, LANDLORD_NUMBER_RE);
export const normalisePropertyNumber = (v: unknown) => regNumber(v, PROPERTY_NUMBER_RE);

/** "b11aa" → "B1 1AA"; null when it is not a UK postcode shape. */
export function normalisePostcode(v: unknown): string | null {
  const s = str(v).toUpperCase().replace(/\s+/g, "");
  const m = POSTCODE_RE.exec(s);
  return m ? `${m[1]} ${m[2]}` : null;
}

export interface Landlord {
  name: string;
  email: string;
  phone: string | null;
  landlord_number: string | null;
}

export function validateLandlord(input: Input): Result<Landlord> {
  const errors: Errors = {};
  const name = oneLine(input.name);
  if (!name) errors.name = "Enter the landlord's name.";
  else if (name.length > 150) errors.name = "Use 150 characters or fewer.";
  const email = str(input.email).toLowerCase();
  if (!email) errors.email = "Enter the landlord's email address.";
  else if (email.length > 254 || !EMAIL_RE.test(email)) errors.email = "Enter an email address, like name@example.co.uk.";
  const phone = oneLine(input.phone);
  if (phone && !/^[0-9+()\- ]{6,30}$/.test(phone)) errors.phone = "Enter a phone number using digits, spaces, + ( ) or -.";
  const landlord_number = normaliseLandlordNumber(input.landlord_number);
  if (landlord_number === false) errors.landlord_number = "Landlord numbers look like L-XXXX-XXXX.";
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { name, email, phone: phone || null, landlord_number: landlord_number || null } };
}

export interface StatusFields {
  status: Status;
  registered_on: ISODate | null;
  property_number: string | null;
  record_completed_on: ISODate | null;
}

/**
 * Checks that the status and its dates agree, and clears fields that belong to later steps:
 * "Property registered" needs its date (P-number optional, checked when given);
 * "Record complete" also needs the completion date, on or after the registration date.
 * Dates may not be after `today` (they record what has happened).
 */
export function validateStatusFields(input: Input, today: ISODate): Result<StatusFields> {
  const errors: Errors = {};
  const status = str(input.status) || "not_started";
  if (!isStatus(status)) return { ok: false, errors: { status: `Status must be one of: ${STATUSES.join(", ")}.` } };
  const date = (key: "registered_on" | "record_completed_on", label: string): ISODate | null => {
    const raw = str(input[key]);
    if (!raw) return null;
    const d = parseUserDate(raw);
    if (!d) errors[key] = `Enter the ${label} as YYYY-MM-DD or DD/MM/YYYY.`;
    else if (d > today) errors[key] = `The ${label} can't be in the future.`;
    return d;
  };
  const rank = statusRank(status);
  const atLeast = (s: Status) => rank >= statusRank(s);
  let registered_on = atLeast("property_registered") ? date("registered_on", "registration date") : null;
  let property_number: string | null = null;
  if (atLeast("property_registered")) {
    const p = normalisePropertyNumber(input.property_number);
    if (p === false) errors.property_number = "Property numbers look like P-XXXX-XXXX.";
    else property_number = p;
    if (!registered_on && !errors.registered_on) errors.registered_on = "Enter the date the property was registered.";
  }
  const record_completed_on = atLeast("record_complete") ? date("record_completed_on", "record completion date") : null;
  if (atLeast("record_complete")) {
    if (!record_completed_on && !errors.record_completed_on) errors.record_completed_on = "Enter the date the property record was completed.";
    else if (record_completed_on && registered_on && record_completed_on < registered_on)
      errors.record_completed_on = "The record can't be completed before the property was registered.";
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { status, registered_on, property_number, record_completed_on } };
}

export interface Property extends StatusFields {
  address: string;
  postcode: string;
  council: string;
  region: string;
  let_status: LetStatus;
  notes: string | null;
}

/** Validates a property (landlord is checked by the caller, against the agency's own landlords). */
export function validateProperty(input: Input, today: ISODate): Result<Property> {
  const errors: Errors = {};
  const address = oneLine(input.address);
  if (!address) errors.address = "Enter the property address.";
  else if (address.length > 300) errors.address = "Use 300 characters or fewer.";
  const postcode = normalisePostcode(input.postcode);
  if (!postcode) errors.postcode = "Enter a UK postcode, like B1 1AA.";
  const council = findCouncil(str(input.council));
  if (!council) errors.council = str(input.council) ? "Pick the council from GOV.UK's list." : "Pick the local council.";
  const letRaw = str(input.let_status).toLowerCase().replace(/[\s-]+/g, "_") || "let";
  if (!isLetStatus(letRaw)) errors.let_status = "Let status must be let, becoming let or not let.";
  const notes = str(input.notes);
  if (notes.length > 2000) errors.notes = "Use 2,000 characters or fewer.";
  const st = validateStatusFields(input, today);
  if (!st.ok) Object.assign(errors, st.errors);
  if (Object.keys(errors).length || !st.ok || !council || !postcode) return { ok: false, errors };
  return {
    ok: true,
    value: { address, postcode, council: council.name, region: council.region, let_status: letRaw as LetStatus, notes: notes || null, ...st.value },
  };
}

/** The date 28 days after registration, by which GOV.UK says the property record must be complete. */
export const recordDueDate = (registeredOn: ISODate): ISODate => addDays(registeredOn, 28);
