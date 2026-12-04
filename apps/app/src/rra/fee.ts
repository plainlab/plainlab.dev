// GOV.UK's pro-rated fee for the Register your rental property service.
//
// Source: GOV.UK, "Register your rental property service: guidance for landlords", published
// 29 Oct 2026, read 4 Dec 2026 — https://www.gov.uk/guidance/register-your-rental-property-service-guidance-for-landlords
//   "The annual service fee is £65 per property. This fee is not subject to VAT."
//   "Your fee will be adjusted to disregard any days before 15 November 2027"
//   Calculating the fee: "(fee / year_length) * (remaining_days - free_days)"
//   "year_length = days between previous renewal date and next renewal date, 365 or 366, depending on whether it is a leap year"
//   "free_days = days until charging starts, during the rollout period any days before 15 November 2027 will be deducted"
//   "If the final figure has more than 2 decimal places, it will always be rounded down."
//   Annual renewal: "Your renewal date for all properties that you register will be 1 year from when you
//   registered your first property." ... "all properties that you register will have the same renewal date."
// Worked examples on that page: registered 15 Dec 2026 → £5.34; registered 25 Jun 2027 → £39.60.
//
// remaining_days is read as the days from the registration date to the landlord's next renewal date
// (both worked examples fit this). The estimate covers the registration payment only, not later
// annual renewals.

import { addYears, daysBetween, type ISODate } from "../shared/dates";

export const FEE_SOURCE_URL = "https://www.gov.uk/guidance/register-your-rental-property-service-guidance-for-landlords";
export const ANNUAL_FEE_PENCE = 6500;
export const CHARGING_STARTS: ISODate = "2027-11-15";

export interface FeeEstimate {
  pence: number;
  yearLength: number;
  remainingDays: number;
  freeDays: number;
  previousRenewal: ISODate;
  nextRenewal: ISODate;
}

/**
 * Fee for registering one property on `registeredOn`, for a landlord whose first property was
 * registered on `landlordFirstRegistration` (defaults to this one). Whole pence, rounded down.
 */
export function proRatedFee(registeredOn: ISODate, landlordFirstRegistration: ISODate = registeredOn): FeeEstimate {
  const first = landlordFirstRegistration < registeredOn ? landlordFirstRegistration : registeredOn;
  let k = 0;
  while (addYears(first, k + 1) <= registeredOn) k++;
  const previousRenewal = addYears(first, k);
  const nextRenewal = addYears(first, k + 1);
  const yearLength = daysBetween(previousRenewal, nextRenewal);
  const remainingDays = daysBetween(registeredOn, nextRenewal);
  const freeDays = Math.max(0, Math.min(remainingDays, daysBetween(registeredOn, CHARGING_STARTS)));
  // Integer arithmetic: pence = floor(6500 × chargeable days ÷ year length), exact, no float error.
  const pence = Math.floor((ANNUAL_FEE_PENCE * (remainingDays - freeDays)) / yearLength);
  return { pence, yearLength, remainingDays, freeDays, previousRenewal, nextRenewal };
}

export const formatPounds = (pence: number): string => `£${Math.floor(pence / 100)}.${String(pence % 100).padStart(2, "0")}`;
