import type { JurisdictionRule, RulePack } from "../types";

// Synthetic, non-legal test fixtures. Reused across reviewed-rules and
// validate-pack tests to prove PROVISIONAL vs HUMAN_REVIEWED are actually
// distinguishable — none of this is real statutory content.

export const FIXTURE_PROVISIONAL_RULE: JurisdictionRule = {
  id: "rule:california:test-fixture:provisional-example",
  jurisdiction: "CALIFORNIA",
  reviewProfileId: "test-fixture",
  title: "Test Fixture Rule — Provisional",
  sourceSection: "Test Fixture § 1(a)",
  sourceName: "Test Fixture Source",
  sourceUrl: "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=TEST&sectionNum=1.",
  ruleStatement: "Synthetic rule statement for testing only — not real legal content.",
  applicability: "Test fixture only.",
  caveats: "None — synthetic fixture.",
  legalEffect: "PROJECT_REQUIREMENT",
  reviewerGuidance: "Synthetic reviewer guidance for testing only.",
  sourceContext: "Synthetic fixture — not sourced from any real statute.",
  packVersion: "v1",
  reviewStatus: "PROVISIONAL",
};

export const FIXTURE_HUMAN_REVIEWED_RULE: JurisdictionRule = {
  ...FIXTURE_PROVISIONAL_RULE,
  id: "rule:california:test-fixture:human-reviewed-example",
  title: "Test Fixture Rule — Human Reviewed",
  reviewStatus: "HUMAN_REVIEWED",
};

export const FIXTURE_RULE_PACK: RulePack = {
  id: "test-fixture-pack",
  version: "v1",
  jurisdiction: "CALIFORNIA",
  reviewProfileId: "test-fixture",
  displayName: "Test Fixture Pack",
  layer: "STATE",
  reviewStatus: "HUMAN_REVIEWED",
  rules: [FIXTURE_PROVISIONAL_RULE, FIXTURE_HUMAN_REVIEWED_RULE],
};

// ---------------------------------------------------------------------------
// Synthetic LOCAL fixtures — Commit 2 (multi-pack composition). Proves the
// LOCAL selection/composition path via injected test-only data ONLY. Never
// registered in lib/rules/select-pack.ts's real RULE_PACKS constant and
// never reachable from production selection. reviewProfileId matches the
// real "building-adu" profile deliberately, so STATE+LOCAL composition tests
// can exercise a realistic single-review scenario where both the real
// California STATE pack and this synthetic LOCAL pack apply together. All
// text below is synthetic/fixture-only — not real legal content.
// ---------------------------------------------------------------------------

export const FIXTURE_LOCAL_RULE: JurisdictionRule = {
  id: "rule:california:building-adu:test-local-fixture-example",
  jurisdiction: "CALIFORNIA",
  reviewProfileId: "building-adu",
  title: "Test Fixture Local Rule — Synthetic",
  sourceSection: "Test Fixture Local § 1(a)",
  sourceName: "Test Fixture Local Source",
  sourceUrl: "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=TEST&sectionNum=2.",
  ruleStatement: "Synthetic local rule statement for testing only — not real legal content.",
  applicability: "Test fixture only.",
  caveats: "None — synthetic fixture.",
  legalEffect: "PROJECT_REQUIREMENT",
  reviewerGuidance: "Synthetic reviewer guidance for testing only.",
  sourceContext: "Synthetic fixture — not sourced from any real statute.",
  packVersion: "v1",
  reviewStatus: "HUMAN_REVIEWED",
};

export const FIXTURE_LOCAL_RULE_PACK: RulePack = {
  id: "test-fixture-local-pack",
  version: "v1",
  jurisdiction: "CALIFORNIA",
  reviewProfileId: "building-adu",
  displayName: "Test Fixture Local Pack",
  layer: "LOCAL",
  jurisdictionId: "us-ca-los-angeles-county",
  reviewStatus: "HUMAN_REVIEWED",
  rules: [FIXTURE_LOCAL_RULE],
};

// Same applicability conditions as FIXTURE_LOCAL_RULE_PACK, but PROVISIONAL
// at the pack level — proves selectRulePacks() excludes an otherwise-
// matching LOCAL pack that has not been human-reviewed as a whole.
export const FIXTURE_PROVISIONAL_LOCAL_RULE_PACK: RulePack = {
  ...FIXTURE_LOCAL_RULE_PACK,
  id: "test-fixture-local-pack-provisional",
  reviewStatus: "PROVISIONAL",
};
