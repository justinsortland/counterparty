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
  rules: [FIXTURE_PROVISIONAL_RULE, FIXTURE_HUMAN_REVIEWED_RULE],
};
