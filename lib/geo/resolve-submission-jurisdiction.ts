// ---------------------------------------------------------------------------
// Single application-level resolution orchestrator (Commit 2). Composes the
// existing lib/geo/ primitives — Census provider -> ResolvedGeography ->
// state jurisdiction resolution -> HUMAN_REVIEWED AHJ mapping resolution —
// into the resolution outcome a Submission's resolvedJurisdictionId /
// resolutionStatus / resolutionSource fields should be derived from. Pure
// composition only: no DB access, never throws (resolveGeographyFromAddress
// already degrades network/parse failures to { status: "ERROR" } rather than
// throwing — see census-provider.ts). Persisting the outcome, including the
// stale-write/race guard, is a separate concern — see
// lib/submissions/apply-jurisdiction-resolution.ts.
//
// Deliberately returns a plain string-literal status union rather than
// importing Prisma's ResolutionStatus enum, matching the existing
// Prisma-independent convention in this file's neighbor, resolution.ts
// (ResolutionInvalidationFields). USER_CONFIRMED is never produced here —
// that transition only ever comes from an explicit user confirmation
// (Commit 3), not from this automatic resolver.
// ---------------------------------------------------------------------------

import type { JurisdictionId } from "../rules/types";
import type { ResolutionSource } from "./resolution";
import type { AhjMapping } from "./types";
import { resolveGeographyFromAddress } from "./census-provider";
import { resolveStateJurisdiction } from "./state";
import { resolveMappedJurisdiction } from "./resolve-mapped-jurisdiction";
import { AHJ_MAPPINGS } from "./mappings";

export type SubmissionResolutionOutcome = {
  resolvedJurisdictionId: JurisdictionId | null;
  resolutionStatus: "UNRESOLVED" | "RESOLVED" | "AMBIGUOUS";
  resolutionSource: ResolutionSource | null;
};

const UNRESOLVED_OUTCOME: SubmissionResolutionOutcome = {
  resolvedJurisdictionId: null,
  resolutionStatus: "UNRESOLVED",
  resolutionSource: null,
};

// `mappings` defaults to the real checked-in registry — the parameter exists
// only so tests can inject a synthetic ambiguous-mapping scenario without
// touching the production AHJ_MAPPINGS registry (which currently has a
// single entry and therefore cannot itself produce AMBIGUOUS).
export async function resolveSubmissionJurisdiction(
  address: string,
  mappings: readonly AhjMapping[] = AHJ_MAPPINGS
): Promise<SubmissionResolutionOutcome> {
  const geoResult = await resolveGeographyFromAddress(address);
  if (geoResult.status !== "MATCHED") return UNRESOLVED_OUTCOME;

  const { geography } = geoResult;
  const stateJurisdictionId = resolveStateJurisdiction(geography);
  const mapped = resolveMappedJurisdiction(geography, mappings);

  // Exactly one trusted (HUMAN_REVIEWED) local AHJ mapping matched — the
  // curated mapping layer decided identity, so "census+curated-mapping" is
  // truthful. Still only ever RESOLVED, never USER_CONFIRMED (see module
  // doc comment).
  if (mapped.status === "RESOLVED") {
    return {
      resolvedJurisdictionId: mapped.jurisdictionId,
      resolutionStatus: "RESOLVED",
      resolutionSource: "census+curated-mapping",
    };
  }

  // Multiple trusted local mappings matched — do not guess one. Fall back to
  // the state jurisdiction (if safely known) as the resolved candidate, but
  // mark AMBIGUOUS rather than RESOLVED so a future confirmation flow knows
  // local identity is still unsettled. The curated mapping layer is what
  // produced this ambiguity, so "census+curated-mapping" remains the
  // truthful source even though the persisted id is state-level.
  if (mapped.status === "AMBIGUOUS") {
    return {
      resolvedJurisdictionId: stateJurisdictionId,
      resolutionStatus: "AMBIGUOUS",
      resolutionSource: "census+curated-mapping",
    };
  }

  // No trusted local mapping matched (mapped.status === "NONE" — this also
  // covers a PROVISIONAL-only match, which resolveMappedJurisdiction()
  // already refuses to treat as trusted). A safely known state is still a
  // real, successful resolution outcome, just with no curated mapping
  // involved — "census" (not "census+curated-mapping") is the truthful
  // source.
  if (stateJurisdictionId) {
    return {
      resolvedJurisdictionId: stateJurisdictionId,
      resolutionStatus: "RESOLVED",
      resolutionSource: "census",
    };
  }

  return UNRESOLVED_OUTCOME;
}
