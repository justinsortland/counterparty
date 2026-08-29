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
