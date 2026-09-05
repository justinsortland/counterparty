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

// ---------------------------------------------------------------------------
// Canonical AHJ (authority-having-jurisdiction) identity — a DISTINCT concept
// from JurisdictionCode above. JurisdictionCode drives rule-pack
// applicability (selectRulePack()/isCaliforniaJurisdiction()) and is
// unaffected by this registry. JurisdictionId is the trusted, stable
// identity a resolved permit-authority record (lib/geo/) maps an address to
// — used at trusted application boundaries (Submission.resolvedJurisdictionId,
// AhjMapping.jurisdictionId), never an arbitrary string. Grows only as real,
// human-reviewed AHJ mappings are added — see lib/geo/mappings.ts.
export const JURISDICTION_IDS = ["us-ca", "us-ca-los-angeles-county"] as const;

export type JurisdictionId = (typeof JURISDICTION_IDS)[number];

export function isJurisdictionId(value: string): value is JurisdictionId {
  return (JURISDICTION_IDS as readonly string[]).includes(value);
}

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

// STATE vs. LOCAL layer a pack occupies — mirrors prisma/schema.prisma's
// RulePackLayer enum exactly (kept as our own string union, not a Prisma
// import, so this DB-free foundation module stays free of any Prisma
// dependency). Not a hierarchy: see AppliedRulePack below.
export type RulePackLayer = "STATE" | "LOCAL";

// One required Submission applicability fact (lib/geo/applicability-facts.ts)
// a pack's eligibility depends on — Commit 2 of the geographic-applicability-
// facts/Coastal Zone gating milestone. Deliberately minimal: a flat
// key/equals pair, no OR/NOT/expression trees, no callbacks, no ranges, no
// custom operators. `key` is currently always "coastal-zone" (the only
// registered ApplicabilityFactKey); `equals` is one of the two trusted
// persisted CoastalZoneFactValue values — never "UNKNOWN", which is only
// ever the absence of a fact (see getCoastalZoneStatus()). A missing fact or
// an effective "UNKNOWN" status means the requirement is UNSATISFIED (fails
// closed), never treated as a wildcard match.
export type ApplicabilityFactRequirement = {
  key: "coastal-zone";
  equals: "INSIDE" | "OUTSIDE";
};

export type RulePack = {
  id: string;
  version: string;
  jurisdiction: JurisdictionCode;
  reviewProfileId: string;
  // Server-controlled friendly label for user-facing "Rule packs" provenance
  // display (lib/reviews/format-review-provenance.ts) — e.g. "California
  // Building ADU". Never the raw machine `id`. Distinct from every
  // JurisdictionRule's own `title` (a per-rule label); this is the pack's
  // own identity, shown once per applied pack, not per rule. Required so a
  // pack still in the CURRENT registry always has a real display name to
  // show — a pack no longer in the registry (a historical Review's
  // provenance pointing at a retired id/version) is never looked up for
  // this field at all; the display helper falls back to a plain
  // "Rule pack <id> <version>" string in that case instead of inventing one.
  displayName: string;
  // Commit 2 (multi-pack composition) additions below.
  layer: RulePackLayer;
  // Canonical AHJ identity this pack is scoped to — required for a LOCAL
  // pack, always absent for a STATE pack. The California STATE pack does
  // NOT claim "us-ca" here: its selection path (select-pack.ts's
  // selectRulePack()) is still the free-text isCaliforniaJurisdiction()
  // check, which never truthfully knows a canonical jurisdiction identity.
  jurisdictionId?: JurisdictionId;
  // Pack-level human-review gate, distinct from each individual rule's own
  // reviewStatus (checked separately by reviewed-rules.ts's
  // getReviewedRules()). Only a HUMAN_REVIEWED pack may ever be returned as
  // an applied/trusted pack by select-pack.ts's selectRulePacks() — a
  // PROVISIONAL pack (e.g. a test-only fixture) is excluded entirely,
  // regardless of whether its applicability conditions otherwise match.
  reviewStatus: RuleReviewStatus;
  // Cumulative Submission-applicability-fact requirements this pack depends
  // on, in addition to the existing jurisdictionId/resolutionStatus/profile
  // gates below (select-pack.ts's selectLocalPack()) — ALL entries must be
  // satisfied (ANDed); there are no OR semantics. Optional and MUST stay
  // optional: the current California STATE pack declares none and its
  // applicability/selection behavior is completely unaffected by this
  // field's existence (see select-pack.test.ts's STATE no-regression
  // coverage). Only ever consulted for a LOCAL pack in this milestone.
  applicabilityFacts?: ApplicabilityFactRequirement[];
  rules: JurisdictionRule[];
};

// One deterministic, ordered applied-pack entry — the runtime unit
// select-pack.ts's selectRulePacks() returns and lib/reviews/persist-
// review.ts persists one ReviewRulePack row per entry from. `position`
// controls deterministic processing/presentation order only (STATE = 0,
// LOCAL = 1 in the current two-layer contract) — it is NOT a legal
// supremacy/precedence signal. `jurisdictionId` is null for a STATE entry
// (see RulePack.jurisdictionId's comment above) and the trusted canonical
// JurisdictionId for a LOCAL entry.
export type AppliedRulePack = {
  pack: RulePack;
  layer: RulePackLayer;
  position: number;
  jurisdictionId: JurisdictionId | null;
};
