// ---------------------------------------------------------------------------
// Rule-pack foundation types — checked-in, deterministic, server-only data.
// No DB model, no live retrieval, no embeddings. See california-building-adu
// .ts for the pilot pack and select-pack.ts for applicability selection.
// ---------------------------------------------------------------------------

// Only two statuses in this milestone. Reviewer/eval catalogs (later commit)
// must only ever draw from HUMAN_REVIEWED rules — see reviewed-rules.ts.
export type RuleReviewStatus = "PROVISIONAL" | "HUMAN_REVIEWED";

export type LegalEffect =
  | "PROJECT_REQUIREMENT"
  | "AGENCY_LIMIT"
  | "APPLICANT_ENTITLEMENT"
  | "PROCEDURAL_PROTECTION";

// Grows only as real packs are added (this commit ships California only).
export type JurisdictionCode = "CALIFORNIA";

export type JurisdictionRule = {
  id: string;
  jurisdiction: JurisdictionCode;
  reviewProfileId: string;
  title: string;
  // Current statute section/subdivision — deliberately NOT baked into `id`,
  // since section numbers can be renumbered independently of the rule's
  // identity (see sourceContext below).
  sourceSection: string;
  sourceName: string;
  sourceUrl: string;
  ruleStatement: string;
  applicability: string;
  caveats: string;
  legalEffect: LegalEffect;
  reviewerGuidance: string;
  sourceContext: string;
  // Denormalized copy of the containing pack's version at authoring time —
  // must equal RulePack.version (validated in validate-pack.ts).
  packVersion: string;
  reviewStatus: RuleReviewStatus;
};

export type RulePack = {
  id: string;
  version: string;
  jurisdiction: JurisdictionCode;
  reviewProfileId: string;
  rules: JurisdictionRule[];
};
