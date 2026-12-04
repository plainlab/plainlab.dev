// Official guidance links for certificates. Official sites only (HSE, GOV.UK, gov.scot). Each link was
// opened and checked on 4 Dec 2026; gov.scot pages answer automated fetches with HTTP 202 but load in a
// browser. The copy never says how often a certificate is needed.

import type { CertKind } from "./status";

export interface Guide { text: string; url: string }
export type Nation = "england" | "scotland";

export const GOVUK_SELF_CATERING = "https://www.gov.uk/guidance/letting-out-a-self-catering-holiday-home-in-england-rules-and-regulations";
export const GOVSCOT_HOST_GUIDANCE = "https://www.gov.scot/publications/short-term-lets-licensing-scheme-part-1-guidance-hosts-operators/";
/** Part 2 of the host guidance, "Getting ready to apply for a licence": fire, gas, electrical and insurance sections. */
export const GOVSCOT_GETTING_READY = GOVSCOT_HOST_GUIDANCE + "pages/2/";
export const GOVSCOT_EPC = "https://www.gov.scot/publications/energy-performance-certificates-guide/";
export const HSE_GAS = "https://www.hse.gov.uk/gas/landlords/";
export const GUIDANCE_CHECKED_ON = "2026-12-04";

const GOVUK = (anchor: string): Guide => ({ text: "GOV.UK", url: `${GOVUK_SELF_CATERING}#${anchor}` });
const GOVSCOT = (url: string): Guide => ({ text: "Scottish Government", url });

const LINKS: Record<CertKind, Record<Nation, Guide>> = {
  gas: { england: { text: "HSE", url: HSE_GAS }, scotland: { text: "HSE", url: HSE_GAS } },
  eicr: { england: GOVUK("electrical-safety"), scotland: GOVSCOT(GOVSCOT_GETTING_READY) },
  epc: { england: GOVUK("energy-performance-certificate-epc"), scotland: GOVSCOT(GOVSCOT_EPC) },
  fire: { england: GOVUK("fire-safety"), scotland: GOVSCOT(GOVSCOT_GETTING_READY) },
  insurance: { england: GOVUK("insurance"), scotland: GOVSCOT(GOVSCOT_GETTING_READY) },
};

export const guidanceFor = (kind: CertKind, nation: Nation): Guide => LINKS[kind][nation];
export const ALL_GUIDANCE_URLS = [...new Set(Object.values(LINKS).flatMap((n) => Object.values(n).map((g) => g.url.split("#")[0])))];
