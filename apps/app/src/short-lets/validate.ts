// Input validation for the short-lets API. Messages are the ones in the design's flows.md.

import { EMAIL_RE } from "../../../../server/waitlist";
import { isISODate } from "../shared/dates";
import type { LicenceRow } from "./status";

export type Input = Record<string, unknown>;
export type Errors = Record<string, string>;

const str = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : typeof v === "number" ? String(v) : "");

export const LET_TYPES = { home_letting: "Home letting", home_sharing: "Home sharing", secondary_letting: "Secondary letting" } as const;
export type LetType = keyof typeof LET_TYPES;
export const LICENCE_STATUSES = { licensed: "Licensed", renewal: "Renewal submitted", temporary: "Temporary licence", exemption: "Exemption" } as const;
export const MIN_PASSWORD = 8;
export const NOTE_MAX = 140;

export function validateCredentials(body: Input, mode: "signup" | "signin"): { email: string; password: string; errors: Errors } {
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const errors: Errors = {};
  if (!email) errors.email = "Enter your email address.";
  else if (email.length > 254 || !EMAIL_RE.test(email)) errors.email = "Enter an email address like name@example.com.";
  if (!password) errors.password = "Enter your password.";
  else if (password.length > 256) errors.password = "Use 256 characters or fewer for your password.";
  else if (mode === "signup" && password.length < MIN_PASSWORD) errors.password = "Use at least 8 characters for your password.";
  return { email, password, errors };
}

const POSTCODE_RE = /^([A-Z]{1,2}[0-9][A-Z0-9]?) ?([0-9][A-Z]{2})$/;

/** Upper-cases a UK postcode and puts one space before the last three characters. Null if it isn't one. */
export function normalisePostcode(v: string): string | null {
  const m = POSTCODE_RE.exec(v.toUpperCase().replace(/\s+/g, ""));
  return m ? `${m[1]} ${m[2]}` : null;
}

export interface PropertyInput {
  name: string;
  address1: string;
  town: string | null;
  postcode: string;
  nation: "england" | "scotland";
  council: string | null;
  max_guests: number;
  let_type: LetType | null;
}

/** isScotCouncil checks the name against the 32-council list in the database. */
export function validateProperty(body: Input, isScotCouncil: (name: string) => boolean): { value?: PropertyInput; errors: Errors } {
  const errors: Errors = {};
  const name = str(body.name);
  const nation = body.nation === "england" || body.nation === "scotland" ? body.nation : null;
  const address1 = str(body.address1);
  const town = str(body.town);
  const postcodeRaw = str(body.postcode);
  const council = str(body.council);
  const guestsRaw = str(body.max_guests);
  const letType = typeof body.let_type === "string" && Object.hasOwn(LET_TYPES, body.let_type) ? (body.let_type as LetType) : null;

  if (!name) errors.name = "Enter a name for this property.";
  else if (name.length > 100) errors.name = "Use 100 characters or fewer for the name.";
  if (!nation) errors.nation = "Choose England or Scotland.";
  if (!address1) errors.address1 = "Enter the first line of the address.";
  else if (address1.length > 200) errors.address1 = "Use 200 characters or fewer for the address.";
  if (town.length > 100) errors.town = "Use 100 characters or fewer for the town or city.";
  const postcode = postcodeRaw ? normalisePostcode(postcodeRaw) : null;
  if (!postcodeRaw) errors.postcode = "Enter the postcode.";
  else if (!postcode) errors.postcode = "Enter a full UK postcode, like EH1 1YZ.";
  if (nation === "scotland" && !isScotCouncil(council)) errors.council = "Choose the council that issues your licence.";
  if (nation === "england" && council.length > 100) errors.council = "Use 100 characters or fewer for the council.";
  const guests = Number(guestsRaw);
  if (!guestsRaw) errors.max_guests = "Enter the most guests at one time.";
  else if (!/^\d{1,2}$/.test(guestsRaw) || guests < 1 || guests > 99) errors.max_guests = "Enter a whole number from 1 to 99.";
  if (nation === "scotland" && !letType) errors.let_type = "Choose the type of short-term let.";

  if (Object.keys(errors).length) return { errors };
  return {
    errors,
    value: {
      name, address1, town: town || null, postcode: postcode!, nation: nation!,
      council: council || null, max_guests: guests, let_type: nation === "scotland" ? letType : null,
    },
  };
}

const BAD_DATE = "Enter a real date, like 18 01 2027.";

export function validateLicence(body: Input): { value?: LicenceRow; errors: Errors } {
  const errors: Errors = {};
  const status = typeof body.status === "string" && Object.hasOwn(LICENCE_STATUSES, body.status) ? (body.status as LicenceRow["status"]) : null;
  const number = str(body.licence_number);
  const date = (k: string) => (typeof body[k] === "string" ? (body[k] as string).trim() : "");
  const issue = date("issue_date"), expiry = date("expiry_date"), submitted = date("renewal_submitted_on");
  if (!status) errors.status = "Choose the licence status.";
  const exempt = status === "exemption";
  if (!exempt) {
    if (!number) errors.licence_number = "Enter the licence number as printed on your licence.";
    else if (number.length > 60) errors.licence_number = "Use 60 characters or fewer for the licence number.";
    if (!expiry) errors.expiry_date = "Enter the expiry date printed on your licence.";
    else if (!isISODate(expiry)) errors.expiry_date = BAD_DATE;
  }
  if (status === "renewal") {
    if (!submitted) errors.renewal_submitted_on = "Enter the date you submitted the renewal.";
    else if (!isISODate(submitted)) errors.renewal_submitted_on = BAD_DATE;
  }
  if (issue && !isISODate(issue)) errors.issue_date = BAD_DATE;
  if (Object.keys(errors).length) return { errors };
  return {
    errors,
    value: {
      status: status!,
      licence_number: exempt ? null : number,
      issue_date: issue || null,
      expiry_date: exempt ? null : expiry,
      renewal_submitted_on: status === "renewal" ? submitted : null,
    },
  };
}

export function validateCertificate(body: Input): { value?: { due_date: string | null; note: string | null }; errors: Errors } {
  const errors: Errors = {};
  const date = typeof body.date === "string" ? body.date.trim() : "";
  const note = str(body.note);
  if (date && !isISODate(date)) errors.date = BAD_DATE;
  if (note.length > NOTE_MAX) errors.note = "Keep the note to 140 characters or fewer.";
  if (Object.keys(errors).length) return { errors };
  return { errors, value: { due_date: date || null, note: note || null } };
}
