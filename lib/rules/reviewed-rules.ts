import type { AppliedRulePack, JurisdictionRule, RulePack } from "./types";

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

// ---------------------------------------------------------------------------
// Multi-pack composition — Commit 2.
// ---------------------------------------------------------------------------

// Thrown by composeReviewedRules() below on any identity-safety violation —
// a duplicate applied-pack id, a duplicate applied-pack position, or a
// duplicate rule id across the composed set. Never thrown for the ordinary
// "nothing applies" case (an empty AppliedRulePack[] composes to []).
export class RulePackCompositionError extends Error {}

// Deterministic composition: validate identity safety, order applied packs
// by `position`, then concatenate each pack's own getReviewedRules() output
// in that order. No merging by topic, no "more specific wins"/precedence
// logic, no rewriting of any field — every rule's original id, sourceUrl,
// sourceName, legalEffect, and reviewerGuidance are preserved verbatim.
// Never independently re-selects packs — this function's output is entirely
// determined by the AppliedRulePack[] it is given (see select-pack.ts's
// selectRulePacks(), the only production caller), so composition never
// diverges from "what selectRulePacks() actually selected."
export function composeReviewedRules(applied: readonly AppliedRulePack[]): JurisdictionRule[] {
  const seenPackIds = new Set<string>();
  const seenPositions = new Set<number>();

  for (const entry of applied) {
    if (seenPackIds.has(entry.pack.id)) {
      throw new RulePackCompositionError(`duplicate rule pack id "${entry.pack.id}" in applied pack set`);
    }
    seenPackIds.add(entry.pack.id);

    if (seenPositions.has(entry.position)) {
      throw new RulePackCompositionError(`duplicate applied-pack position ${entry.position}`);
    }
    seenPositions.add(entry.position);
  }

  const ordered = [...applied].sort((a, b) => a.position - b.position);

  const rules: JurisdictionRule[] = [];
  const seenRuleIds = new Set<string>();
  for (const entry of ordered) {
    for (const rule of getReviewedRules(entry.pack)) {
      if (seenRuleIds.has(rule.id)) {
        throw new RulePackCompositionError(`duplicate rule id "${rule.id}" across applied rule packs`);
      }
      seenRuleIds.add(rule.id);
      rules.push(rule);
    }
  }

  return rules;
}
