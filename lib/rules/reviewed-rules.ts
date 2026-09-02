import type { JurisdictionRule, RulePack } from "./types";

// Only HUMAN_REVIEWED rules are ever eligible for reviewer catalogs (see
// lib/ai/reviewer.ts's buildJurisdictionRuleItems(), called from
// buildEvidenceCatalog(), which selects a pack via selectRulePack() and
// then calls this function on it). For the current california-building-adu
// pilot pack, both the setback and height rules are HUMAN_REVIEWED
// (approved after source review), so this returns both. A pack may still
// contain PROVISIONAL rules that are correctly excluded here until they,
// too, are reviewed and flipped to HUMAN_REVIEWED — that is expected, not a
// bug.
export function getReviewedRules(pack: RulePack): JurisdictionRule[] {
  return pack.rules.filter((rule) => rule.reviewStatus === "HUMAN_REVIEWED");
}
