import type { JurisdictionRule, RulePack } from "./types";

// Only HUMAN_REVIEWED rules are ever eligible for reviewer catalogs
// (wiring is a later commit). With the current pilot pack — both rules
// PROVISIONAL — this returns an empty array; that is expected, not a bug.
export function getReviewedRules(pack: RulePack): JurisdictionRule[] {
  return pack.rules.filter((rule) => rule.reviewStatus === "HUMAN_REVIEWED");
}
