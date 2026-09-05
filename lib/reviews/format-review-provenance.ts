// ---------------------------------------------------------------------------
// formatReviewProfileLabel — pure, defensive display formatting for a
// Review's persisted reviewProfileId/reviewProfileVersion (see
// prisma/schema.prisma, lib/reviews/persist-review.ts). Handles all three
// possible states of these two nullable columns:
//   - both present (normal post-migration review) → "<id> (<version>)"
//   - both null (historical pre-migration review)  → "Not recorded"
//   - exactly one present (malformed/manually-edited data — not an expected
//     real path, but handled defensively) → "Not recorded", same as both-null,
//     rather than showing a nonsensical partial value like "building-adu
//     (unknown)".
// Never re-derives a profile from current Submission state — the two
// persisted values (or their absence) are the only inputs.
// ---------------------------------------------------------------------------

export function formatReviewProfileLabel(
  reviewProfileId: string | null,
  reviewProfileVersion: string | null
): string {
  if (reviewProfileId && reviewProfileVersion) {
    return `${reviewProfileId} (${reviewProfileVersion})`;
  }
  return "Not recorded";
}

// ---------------------------------------------------------------------------
// formatRulePacksLabel — compact "Rule packs" provenance line (multi-pack
// provenance milestone, Commit 3).
//
// Source of truth: a Review's persisted `ReviewRulePack[]` child rows
// (prisma/schema.prisma) — the authoritative, order-preserving multi-pack
// provenance model. This module intentionally does NOT read/fall back to
// the legacy singular `Review.rulePackId`/`rulePackVersion` mirror anywhere
// — those two columns are a TEMPORARY STATE-only compatibility mirror
// during the migration to multi-pack provenance (see their doc comment in
// prisma/schema.prisma and lib/reviews/persist-review.ts's
// deriveRulePackProvenance()), not a second source of truth for display.
// Historical Reviews were additively backfilled with an equivalent
// ReviewRulePack row wherever the legacy mirror was fully populated, so a
// caller reading `Review.rulePacks` (ordered by `position` — see below)
// already sees the same one-pack provenance for those rows without this
// module ever touching the legacy columns itself.
//
// Ordering: callers MUST load `rulePacks` ordered by `position` ASC at the
// query level (never relying on relation insertion order) — see e.g. the
// submission detail and report pages' `orderBy: { position: "asc" }`
// Prisma selects. This function ALSO explicitly re-sorts by `position`
// before rendering, so its output is correct even if a caller passes
// unordered data; it never reorders by any other field and never invents an
// order when two entries somehow share a position (not possible in practice
// — `@@unique([reviewId, position])` — but this function does not special-
// case or crash on it either, since a stable sort just preserves whatever
// order such invalid data arrived in).
//
// Layer (`STATE`/`LOCAL`) is deliberately never rendered — see
// prisma/schema.prisma's `RulePackLayer` doc comment and this milestone's
// scope notes: there is no real local rule pack yet, and no legal
// precedence/conflict semantics exist to justify surfacing the raw layer
// enum to a user. Position order alone drives display order.
//
// Generalizes to any number of ordered entries (not hard-coded to "one
// STATE slot + one LOCAL slot") so a future Review with, say, zero STATE +
// one LOCAL pack, or more than two packs, renders correctly with no changes
// here — see format-review-provenance.test.ts's "future shapes" coverage.
// ---------------------------------------------------------------------------

import { RULE_PACKS } from "../rules/select-pack";

export type ReviewRulePackProvenanceEntry = {
  rulePackId: string;
  rulePackVersion: string;
  position: number;
};

// Looks up a friendly display name from the CURRENT rule-pack registry —
// by id AND version together, never by id alone. If a pack with this id
// exists in the registry today but at a DIFFERENT version than what this
// Review actually recorded, that is treated the same as "not registered"
// (registered === undefined below) — this function never presents a
// current pack's metadata as if it described a different, historical
// version of that pack, and it never reconstructs old rule content from the
// current registry.
function findRegisteredPack(rulePackId: string, rulePackVersion: string) {
  return RULE_PACKS.find((pack) => pack.id === rulePackId && pack.version === rulePackVersion);
}

// One applied pack's display label. A pack still present in the current
// registry (at the exact recorded version) shows its server-controlled
// `displayName` plus version (e.g. "California Building ADU v1"). A pack no
// longer in the registry (or present only at a different version) — e.g. a
// historical Review referencing a retired id/version — falls back to a
// safe, clearly-provenance string that never invents a friendly legal name:
// "Rule pack <id> <version>". (`rulePackVersion` already carries its own
// "v" prefix, e.g. "v1" — this fallback does not prepend a second one.)
export function formatRulePackEntryLabel(entry: ReviewRulePackProvenanceEntry): string {
  const registered = findRegisteredPack(entry.rulePackId, entry.rulePackVersion);
  if (registered) {
    return `${registered.displayName} ${entry.rulePackVersion}`;
  }
  return `Rule pack ${entry.rulePackId} ${entry.rulePackVersion}`;
}

// Full "Rule packs" line value, or null for a Review with zero applied
// packs — callers omit the whole line in that case (matching this
// milestone's "zero-pack behavior": no fabricated value, no line implying a
// pack was ever considered). Multiple entries are joined with " · ",
// matching this codebase's existing separator convention for a compact
// multi-value metadata line (e.g. ReviewProfile.focusAreas.join(" · ") in
// lib/ai/reviewer.ts).
export function formatRulePacksLabel(entries: ReviewRulePackProvenanceEntry[]): string | null {
  if (entries.length === 0) return null;
  const ordered = [...entries].sort((a, b) => a.position - b.position);
  return ordered.map(formatRulePackEntryLabel).join(" · ");
}
