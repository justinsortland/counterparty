import type { RulePack } from "./types";
import { validateRulePack } from "./validate-pack";

// ---------------------------------------------------------------------------
// Los Angeles County ADU/JADU rental-duration rule pack — the first
// production LOCAL rule pack (see california-building-adu.ts for the
// sibling STATE pack this composes alongside).
//
// Legal source: Los Angeles County Code, Title 22 — Planning and Zoning, §
// 22.140.640 — Accessory Dwelling Units and Junior Accessory Dwelling Units.
// Operative locator: § 22.140.640(F)(2) — Duration of Tenancy. Los Angeles
// County is the issuing governmental authority; Municode
// (library.municode.com) is only the official online code publisher/host —
// see lib/rules/source-url.ts's ALLOWED_SOURCE_URL_DOMAINS.
//
// Confirmed current wording: "An accessory dwelling unit or a junior
// accessory dwelling unit may only be used as a rental unit for a period of
// more than 30 consecutive days, in accordance with Section 22.140.770
// (Short-Term Rentals)." An older/historical version of this subsection used
// "at least 30 consecutive days" — that superseded wording is deliberately
// NOT used anywhere in this file: under the current rule, an exact 30-day
// rental period does not satisfy it; 31+ consecutive days does.
//
// Coastal applicability: § 22.140.640(B) sends Coastal Zone ADUs/JADUs to
// the applicable Local Coastal Program instead of this section. This is
// enforced STRUCTURALLY via this pack's own applicabilityFacts requirement
// below (coastal-zone: OUTSIDE) — not merely in prose — so a Coastal Zone
// submission (e.g. Marina del Rey) never has this rule selected at all (see
// lib/rules/select-pack.ts's selectLocalPack()/applicabilityFactsSatisfied()).
// ---------------------------------------------------------------------------

export const LA_COUNTY_BUILDING_ADU_RULE_PACK_VERSION = "v1";

const SOURCE_URL =
  "https://library.municode.com/ca/los_angeles_county/codes/code_of_ordinances?nodeId=TIT22PLZO_DIV7STSPUS_CH22.140STSPUS_22.140.134CA";

export const LOS_ANGELES_COUNTY_BUILDING_ADU_PACK: RulePack = {
  id: "los-angeles-county-building-adu",
  version: LA_COUNTY_BUILDING_ADU_RULE_PACK_VERSION,
  jurisdiction: "CALIFORNIA",
  reviewProfileId: "building-adu",
  displayName: "Los Angeles County Building ADU",
  layer: "LOCAL",
  jurisdictionId: "us-ca-los-angeles-county",
  reviewStatus: "HUMAN_REVIEWED",
  // Structural Coastal Zone gate (see header comment above) — ANDed on top
  // of selectLocalPack()'s existing USER_CONFIRMED + canonical-jurisdiction-
  // id + HUMAN_REVIEWED gates. A missing/UNKNOWN coastal-zone fact fails
  // closed (this pack is never selected), exactly like any other
  // applicabilityFacts requirement.
  applicabilityFacts: [{ key: "coastal-zone", equals: "OUTSIDE" }],
  rules: [
    {
      id: "rule:california:building-adu:los-angeles-county-rental-duration",
      jurisdiction: "CALIFORNIA",
      reviewProfileId: "building-adu",
      title: "Los Angeles County ADU/JADU rental duration",
      sourceSection: "LA County Code § 22.140.640(F)(2) — Duration of Tenancy",
      sourceName: "Los Angeles County Code",
      sourceUrl: SOURCE_URL,
      ruleStatement:
        "If an accessory dwelling unit (ADU) or junior accessory dwelling unit (JADU) is used as a rental unit, the rental period must be more than 30 consecutive days — a rental period of exactly 30 consecutive days does not satisfy this rule; a rental period of 31 or more consecutive days does. This is a restriction on the ADU/JADU's own rental tenancy duration, referencing Section 22.140.770 (Short-Term Rentals).",
      applicability:
        "Applies only when the ADU/JADU is actually used, or proposed to be used, as a rental unit. This rule does not require an ADU/JADU to be rented at all, and does not prohibit renting one generally — it only constrains tenancy duration once a rental use exists. It does not imply every application must include a rental-duration statement, and the absence of one is not itself evidence of a violation.",
      caveats:
        "Do not infer noncompliance merely because rental duration is unaddressed in the submission. This rule's Coastal Zone carve-out (§ 22.140.640(B)) is enforced structurally by this pack's own coastal-zone: OUTSIDE applicabilityFacts requirement, not by this text — a Coastal Zone submission never has this rule supplied at all.",
      legalEffect: "PROJECT_REQUIREMENT",
      reviewerGuidance:
        "Raise a finding under this rule only when the submission's own facts affirmatively indicate a conflicting rental duration or use: a stated intended rental period of 30 consecutive days or fewer, an explicit short-term/vacation-rental use for the ADU/JADU, or another explicit tenancy statement inconsistent with the >30-consecutive-day requirement. Do not infer a violation merely because rental duration is omitted, unstated, or unclear — absence of information is never evidence of noncompliance, and this rule does not require an ADU/JADU to be rented or imply every application must address rental duration. Do not re-litigate Coastal Zone applicability here; the pack-level coastal-zone requirement already controls whether this rule reaches you at all. Prefer REVISE_DOCUMENT only when the conflicting statement is literally in a submitted document; use PROVIDE_INFORMATION only if clarification is genuinely needed; use RESOLVE_WITH_AHJ when legal/use applicability is genuinely uncertain — never assert a violation on unclear facts, and never treat this as a design requirement or an agency deadline.",
      sourceContext:
        "Current as of the version of LA County Code § 22.140.640(F)(2) confirmed for this pack: \"may only be used as a rental unit for a period of more than 30 consecutive days, in accordance with Section 22.140.770 (Short-Term Rentals).\" An older/historical version of this subsection used \"at least 30 consecutive days\" — that superseded wording is NOT used here; reconfirm current section text before any future edit to this rule.",
      packVersion: LA_COUNTY_BUILDING_ADU_RULE_PACK_VERSION,
      reviewStatus: "HUMAN_REVIEWED",
    },
  ],
};

// Fail fast at import time rather than shipping a silently malformed pack —
// same convention as california-building-adu.ts.
const packErrors = validateRulePack(LOS_ANGELES_COUNTY_BUILDING_ADU_PACK);
if (packErrors.length > 0) {
  throw new Error(`Invalid los-angeles-county-building-adu rule pack: ${packErrors.join("; ")}`);
}
