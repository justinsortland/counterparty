import type { RulePack } from "./types";
import { validateRulePack } from "./validate-pack";

// ---------------------------------------------------------------------------
// California ADU/JADU rule pack — pilot content only (setback + height).
//
// Legal source: Government Code Chapter 13 (§§ 66310–66342), Division 1,
// Title 7, enacted by SB 477 (Ch. 7, Statutes of 2024, effective March 25,
// 2024). Section numbers within this chapter have been amended since
// enactment (e.g. § 66324 renumbered to § 66311.5 via SB 543, operative Jan
// 1, 2026) — hence sourceContext below, not the rule `id`, carries the
// section-instability caveat, and reviewerGuidance/`applicability` are
// unmodified verbatim human-curated text. Every field here is sourced only
// from the research context supplied for this milestone; nothing here is
// model- or agent-generated legal content.
//
// Foundation only — not wired into the reviewer/prompt/evidence path yet.
// ---------------------------------------------------------------------------

export const RULE_PACK_VERSION = "v1";

const SOURCE_CONTEXT =
  "Current as of Chapter 13 (Gov. Code §§ 66310–66342), enacted by SB 477 (Ch. 7, Statutes of 2024, effective March 25, 2024). Section numbers within this chapter have been amended since enactment (e.g., § 66324 renumbered to § 66311.5 via SB 543, operative Jan 1, 2026) — reconfirm current section text before any status change to HUMAN_REVIEWED.";

export const CALIFORNIA_BUILDING_ADU_PACK: RulePack = {
  id: "california-building-adu",
  version: RULE_PACK_VERSION,
  jurisdiction: "CALIFORNIA",
  reviewProfileId: "building-adu",
  displayName: "California Building ADU",
  // STATE layer, no jurisdictionId — selected via the free-text
  // isCaliforniaJurisdiction() path (select-pack.ts), which never
  // truthfully knows a canonical jurisdiction identity. Both rules below
  // are HUMAN_REVIEWED, so this pack-level gate is a no-op today but keeps
  // this pack subject to the same trusted-pack gate as any future pack.
  layer: "STATE",
  reviewStatus: "HUMAN_REVIEWED",
  rules: [
    {
      id: "rule:california:building-adu:setback",
      jurisdiction: "CALIFORNIA",
      reviewProfileId: "building-adu",
      title: "ADU Setback — State Maximum",
      sourceSection: "Gov. Code §§ 66314(d)(7), 66321(b)(3)",
      sourceName: "California Government Code",
      sourceUrl:
        "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66314.",
      ruleStatement:
        "A local agency cannot require more than a 4-foot side/rear setback for a qualifying accessory dwelling unit. No setback is required at all for a qualifying conversion of existing living area or an existing accessory structure.",
      applicability:
        "Qualifying ADU under Government Code Chapter 13; distinguishes new construction (4-ft cap applies) from conversion of an existing structure (no setback requirement at all). See also Gov. Code § 66321(b)(3) (cross-reference).",
      caveats:
        "This is a ceiling on what a local agency may demand, not a floor the applicant's design must clear — a design with a larger-than-4-ft setback is not automatically non-compliant with anything.",
      legalEffect: "AGENCY_LIMIT",
      reviewerGuidance:
        "Use this rule only to assess whether a stated or implied local setback requirement is more restrictive than the state maximum (no more than 4 ft side/rear for a qualifying ADU; no setback at all for a qualifying conversion). Do not treat the design's own setback distance as a deficiency by itself — a design with a larger-than-4-ft setback is not non-compliant. Only raise a finding if the submission establishes the local agency is requiring something stricter than this ceiling.",
      sourceContext: SOURCE_CONTEXT,
      packVersion: RULE_PACK_VERSION,
      reviewStatus: "HUMAN_REVIEWED",
    },
    {
      id: "rule:california:building-adu:height",
      jurisdiction: "CALIFORNIA",
      reviewProfileId: "building-adu",
      title: "ADU Height — State Minimum",
      sourceSection: "Gov. Code § 66321(b)(4)(A)–(D)",
      sourceName: "California Government Code",
      sourceUrl:
        "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66321.",
      ruleStatement:
        "A local agency must allow at least 16 feet of height for a detached ADU on a lot with a single-family or multifamily dwelling. A local agency must allow 18 feet, plus an additional 2 feet for a roof pitch aligned with the primary dwelling's roof pitch, if the lot is within one-half mile walking distance of a major transit stop or high-quality transit corridor. A local agency must separately allow 18 feet (no roof-pitch bonus) if the lot has an existing or proposed multistory multifamily dwelling. For an attached ADU, the agency must allow at least 25 feet, or the primary dwelling's local height limit, whichever is lower.",
      applicability:
        "Depends on attached vs. detached (usually stated in scope text); the 18-ft transit/multistory tier additionally depends on transit proximity or an existing/proposed multistory multifamily dwelling on the lot, facts not reliably present in typical scope-of-work text.",
      caveats:
        "This is a floor the agency must allow, not a ceiling the design must stay under — a design at or below the applicable minimum is not deficient on that basis. The 18-ft tier should not be assumed to apply without an explicit statement in the submission; treat the base 16-ft (detached) / 25-ft-or-lower (attached) thresholds as the usable part for this pilot. For attached ADUs, § 66321(b)(4)(D) also permits the local agency to cap the unit at two stories even within the 25-ft-or-lower allowance — a local two-story limit is not by itself a violation of this rule.",
      legalEffect: "APPLICANT_ENTITLEMENT",
      reviewerGuidance:
        "Use this rule to determine whether the applicant is entitled to at least a 16 ft height allowance (detached, non-transit case) or, for an attached ADU, the lesser of 25 ft or the primary dwelling's local height limit. Do not treat a design at or below this floor as deficient on that basis alone. Only raise a finding if the submission shows a stated local limit or plan-check comment that would deny the applicant this minimum. For an attached ADU, do not treat a local limit of no more than two stories as a denial of the height minimum — § 66321(b)(4)(D) does not require the agency to allow an attached ADU to exceed two stories even within the 25-ft-or-lower allowance.",
      sourceContext: SOURCE_CONTEXT,
      packVersion: RULE_PACK_VERSION,
      reviewStatus: "HUMAN_REVIEWED",
    },
  ],
};

// Fail fast at import time rather than shipping a silently malformed pack.
const packErrors = validateRulePack(CALIFORNIA_BUILDING_ADU_PACK);
if (packErrors.length > 0) {
  throw new Error(`Invalid california-building-adu rule pack: ${packErrors.join("; ")}`);
}
