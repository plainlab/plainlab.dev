// Official guidance links for certificates. Official sites only (HSE, GOV.UK, gov.scot). Each link was
// opened and checked on 4 Dec 2026; gov.scot pages answer automated fetches with HTTP 202 but load in a
// browser. The copy never says how often a certificate is needed.

import type { CertKind } from "./status";

export interface Guide { text: string; url: string }
export type Nation = "england" | "scotland";

export const GOVUK_SELF_CATERING = "https://www.gov.uk/guidance/letting-out-a-self-catering-holiday-home-in-england-rules-and-regulations";
export const GOVSCOT_HOST_GUIDANCE = "https://www.gov.scot/publications/short-term-lets-licensing-scheme-part-1-guidance-hosts-operators/";
/** Part 2 of the host guidance, "Getting ready to apply for a licence". Its "(d) Mandatory conditions" section has
 *  sub-headings "Fire safety: general" (para 2.25), "Electrical safety" (2.40) and "Insurance for buildings and public
 *  liability" (2.63); checked in a browser on 4 Dec 2026. The headings have no ids, so the links use text fragments
 *  (#:~:text=). Browsers without text-fragment support open the same page at the top. */
export const GOVSCOT_GETTING_READY = GOVSCOT_HOST_GUIDANCE + "pages/2/";
export const GOVSCOT_FIRE = GOVSCOT_GETTING_READY + "#:~:text=" + encodeURIComponent("Fire safety: general");
export const GOVSCOT_ELECTRICAL = GOVSCOT_GETTING_READY + "#:~:text=" + encodeURIComponent("If you have electrical fittings or items in the premises");
export const GOVSCOT_INSURANCE = GOVSCOT_GETTING_READY + "#:~:text=" + encodeURIComponent("Insurance for buildings and public liability");
export const GOVSCOT_EPC = "https://www.gov.scot/publications/energy-performance-certificates-guide/";
export const HSE_GAS = "https://www.hse.gov.uk/gas/landlords/";
export const GUIDANCE_CHECKED_ON = "2026-12-04";

const GOVUK = (anchor: string): Guide => ({ text: "GOV.UK", url: `${GOVUK_SELF_CATERING}#${anchor}` });
const GOVSCOT = (url: string): Guide => ({ text: "Scottish Government", url });

const LINKS: Record<CertKind, Record<Nation, Guide>> = {
  gas: { england: { text: "HSE", url: HSE_GAS }, scotland: { text: "HSE", url: HSE_GAS } },
  eicr: { england: GOVUK("electrical-safety"), scotland: GOVSCOT(GOVSCOT_ELECTRICAL) },
  epc: { england: GOVUK("energy-performance-certificate-epc"), scotland: GOVSCOT(GOVSCOT_EPC) },
  fire: { england: GOVUK("fire-safety"), scotland: GOVSCOT(GOVSCOT_FIRE) },
  insurance: { england: GOVUK("insurance"), scotland: GOVSCOT(GOVSCOT_INSURANCE) },
};

export const guidanceFor = (kind: CertKind, nation: Nation): Guide => LINKS[kind][nation];
export const ALL_GUIDANCE_URLS = [...new Set(Object.values(LINKS).flatMap((n) => Object.values(n).map((g) => g.url.split("#")[0])))];
