// Submission jurisdiction-resolution persistence semantics. Narrow,
// closed-union application types layered over the raw nullable `String`
// Prisma columns (Submission.resolutionSource) — trusted application code
// must only ever read/write a ResolutionSource, never an arbitrary string.
//
// "census+curated-mapping": resolvedJurisdictionId was produced by the
// Census geography provider (lib/geo/census-provider.ts) plus a checked-in
// HUMAN_REVIEWED AhjMapping (lib/geo/mappings.ts /
// resolve-mapped-jurisdiction.ts) — no human confirmed it for this specific
// submission. Also used for the AMBIGUOUS outcome (multiple matching
// HUMAN_REVIEWED local mappings): the curated mapping layer is what produced
// the ambiguity, even though the persisted resolvedJurisdictionId in that
// case is only the state-level jurisdiction.
// "census": resolvedJurisdictionId was produced by Census geography alone
// (lib/geo/state.ts's resolveStateJurisdiction()), with no curated AHJ
// mapping participating at all — i.e. no HUMAN_REVIEWED local mapping
// matched. Using "census+curated-mapping" here would be untruthful, since
// the mapping table never matched anything for this resolution.
// "user-confirmed": a human explicitly confirmed the resolved jurisdiction
// for this submission (Commit 3's confirmation UI).
//
// Deliberately no fourth "legacy/free-text" value: resolutionSource is only
// ever set alongside a real resolution attempt (see ResolutionStatus below);
// a submission that has never been resolved simply has resolutionSource:
// null, which is not a distinct source, just "not yet resolved."
export const RESOLUTION_SOURCES = ["census+curated-mapping", "census", "user-confirmed"] as const;

export type ResolutionSource = (typeof RESOLUTION_SOURCES)[number];

export function isResolutionSource(value: string): value is ResolutionSource {
  return (RESOLUTION_SOURCES as readonly string[]).includes(value);
}

// Pure helper only — NOT wired into any submission update path in this
// commit. Commit 2 will call this when an address changes on an already-
// resolved submission, to reset resolution back to UNRESOLVED rather than
// silently keeping a resolution computed for the old address.
export type ResolutionInvalidationFields = {
  resolvedJurisdictionId: null;
  resolutionStatus: "UNRESOLVED";
  resolutionSource: null;
};

export function resolutionInvalidationForAddressChange(): ResolutionInvalidationFields {
  return { resolvedJurisdictionId: null, resolutionStatus: "UNRESOLVED", resolutionSource: null };
}
