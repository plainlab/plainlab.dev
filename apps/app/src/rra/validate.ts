// Input validation for landlords, properties and status changes. Every function returns either the
// cleaned value to store or field → message errors written for the person filling the form.

import { EMAIL_RE } from "../../../../server/waitlist";
import { addDays, parseUserDate, type ISODate } from "../shared/dates";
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

/** Messages shared by the forms and the API (copy from the design's flows.md). */
export const MSG = {
  email: "Enter an email address like name@example.com.",
  phone: "Enter a phone number using digits, spaces and + ( ) -, or leave it blank.",
  landlordNumber: "Enter the landlord number like L-1234-5678, or leave it blank.",
  propertyNumber: "Enter the property number like P-1234-5678, or leave it blank.",
  postcode: "Enter a full UK postcode, like AB1 2CD.",
  councilUnknown: "We can't find that council. Pick one from the list, or check GOV.UK Find your local council.",
  letStatus: "Choose whether the property is let, becoming let or not let.",
  duplicate: "A property with this address and postcode is already on your board.",
  govukLink: "Don't paste links from GOV.UK here. PlainLab never stores the links GOV.UK sends you.",
} as const;

/** Anything that looks like a link to a gov.uk page (the agent links GOV.UK sends must not be stored). */
export const GOVUK_LINK_RE = /(?:https?:\/\/|www\.)\S*gov\.uk|\bgov\.uk\//i;

/** Optional free-text note: up to 2,000 characters, no GOV.UK links. */
export function validateNote(v: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  const s = str(v);
  if (s.length > 2000) return { ok: false, error: "Use 2,000 characters or fewer." };
  if (GOVUK_LINK_RE.test(s)) return { ok: false, error: MSG.govukLink };
  return { ok: true, value: s || null };
}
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
  else if (GOVUK_LINK_RE.test(name)) errors.name = MSG.govukLink;
  const email = str(input.email).toLowerCase();
  if (!email) errors.email = "Enter the landlord's email address.";
  else if (email.length > 254 || !EMAIL_RE.test(email)) errors.email = MSG.email;
  const phone = oneLine(input.phone);
  if (phone && !/^[0-9+()\- ]{6,30}$/.test(phone)) errors.phone = MSG.phone;
  const landlord_number = normaliseLandlordNumber(input.landlord_number);
  if (landlord_number === false) errors.landlord_number = MSG.landlordNumber;
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { name, email, phone: phone || null, landlord_number: landlord_number || null } };
}

/**
 * GOV.UK's register opens on 15 December 2026 (Source A, the region table: the first windows open
 * "15 December 2026"), so no property can have been registered earlier.
 */
export const REGISTER_OPENS: ISODate = "2026-12-15";
export const MSG_BEFORE_REGISTER_OPENS = "GOV.UK's register opens on 15 December 2026. Check the date.";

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
 * Dates may not be after `today` (they record what has happened) or before GOV.UK's register opens.
 */
export function validateStatusFields(input: Input, today: ISODate): Result<StatusFields> {
  const errors: Errors = {};
  const status = str(input.status) || "not_started";
  if (!isStatus(status)) return { ok: false, errors: { status: `Status must be one of: ${STATUSES.join(", ")}.` } };
  const date = (key: "registered_on" | "record_completed_on", label: string): ISODate | null => {
    const raw = str(input[key]);
    if (!raw) return null;
    const d = parseUserDate(raw);
    if (!d) errors[key] = `Enter the ${label} as a real date, like 15/12/2026.`;
    else if (d > today) errors[key] = `The ${label} can't be in the future.`;
    else if (d < REGISTER_OPENS) errors[key] = MSG_BEFORE_REGISTER_OPENS;
    return d;
  };
  const rank = statusRank(status);
  const atLeast = (s: Status) => rank >= statusRank(s);
  let registered_on = atLeast("property_registered") ? date("registered_on", "registered date") : null;
  let property_number: string | null = null;
  if (atLeast("property_registered")) {
    const p = normalisePropertyNumber(input.property_number);
    if (p === false) errors.property_number = MSG.propertyNumber;
    else property_number = p;
    if (!registered_on && !errors.registered_on) errors.registered_on = "Enter the date the property was registered.";
  }
  const record_completed_on = atLeast("record_complete") ? date("record_completed_on", "completed date") : null;
  if (atLeast("record_complete")) {
    if (!record_completed_on && !errors.record_completed_on) errors.record_completed_on = "Enter the date the record was completed.";
    else if (record_completed_on && registered_on && record_completed_on < registered_on)
      errors.record_completed_on = "The completed date can't be before the registered date.";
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
  else if (GOVUK_LINK_RE.test(address)) errors.address = MSG.govukLink;
  const postcode = normalisePostcode(input.postcode);
  if (!str(input.postcode)) errors.postcode = "Enter the postcode.";
  else if (!postcode) errors.postcode = MSG.postcode;
  const council = findCouncil(str(input.council));
  if (!council) errors.council = str(input.council) ? MSG.councilUnknown : "Choose the local council.";
  const letRaw = str(input.let_status).toLowerCase().replace(/[\s-]+/g, "_");
  if (!isLetStatus(letRaw)) errors.let_status = MSG.letStatus;
  const notes = validateNote(input.notes);
  if (!notes.ok) errors.notes = notes.error;
  const st = validateStatusFields(input, today);
  if (!st.ok) Object.assign(errors, st.errors);
  if (Object.keys(errors).length || !st.ok || !council || !postcode) return { ok: false, errors };
  return {
    ok: true,
    value: { address, postcode, council: council.name, region: council.region, let_status: letRaw as LetStatus, notes: notes.ok ? notes.value : null, ...st.value },
  };
}

/** The date 28 days after registration, by which GOV.UK says the property record must be complete. */
export const recordDueDate = (registeredOn: ISODate): ISODate => addDays(registeredOn, 28);
