// ---------------------------------------------------------------------------
// Single application-level resolution orchestrator (Commit 2, extended in
// the Coastal Zone gating commit). Composes the existing lib/geo/ primitives
// — Census provider -> ResolvedGeography -> state jurisdiction resolution ->
// HUMAN_REVIEWED AHJ mapping resolution -> HUMAN_REVIEWED Coastal Zone GIS
// provider — into the resolution outcome a Submission's
// resolvedJurisdictionId/resolutionStatus/resolutionSource fields AND its
// coastal-zone SubmissionApplicabilityFact row should be derived from. Pure
// composition only: no DB access, never throws (resolveGeographyFromAddress
// already degrades network/parse failures to { status: "ERROR" } rather than
// throwing — see census-provider.ts; resolveCoastalZoneStatus() does the
// same — see coastal-zone-provider.ts). Persisting the outcome, including
// both stale-write/race guards, is a separate concern — see
// lib/submissions/apply-jurisdiction-resolution.ts.
//
// Deliberately returns a plain string-literal status union rather than
// importing Prisma's ResolutionStatus enum, matching the existing
// Prisma-independent convention in this file's neighbor, resolution.ts
// (ResolutionInvalidationFields). USER_CONFIRMED is never produced here —
// that transition only ever comes from an explicit user confirmation
// (Commit 3), not from this automatic resolver.
//
// The Coastal Zone fact is resolved from the SAME single Census response
// already fetched for AHJ resolution above (geography.coordinates) — never
// a second live Census call — and is entirely independent of AHJ
// resolution outcome/status: it is attached to whichever outcome branch
// below is ultimately returned (including the final UNRESOLVED fallback),
// since a project's coastal-zone status has nothing to do with whether its
// AHJ happened to resolve.
// ---------------------------------------------------------------------------

import type { JurisdictionId } from "../rules/types";
import type { ResolutionSource } from "./resolution";
import type { AhjMapping, Coordinates } from "./types";
import type { ApplicabilityFactSource, CoastalZoneFactValue } from "./applicability-facts";
import type { CoastalZoneSourceConfig } from "./coastal-zone-source";
import { resolveGeographyFromAddress } from "./census-provider";
import { resolveStateJurisdiction } from "./state";
import { resolveMappedJurisdiction } from "./resolve-mapped-jurisdiction";
import { AHJ_MAPPINGS } from "./mappings";
import { resolveCoastalZoneStatus } from "./coastal-zone-provider";
import { COASTAL_ZONE_SOURCE } from "./coastal-zone-source";

export type SubmissionResolutionOutcome = {
  resolvedJurisdictionId: JurisdictionId | null;
  resolutionStatus: "UNRESOLVED" | "RESOLVED" | "AMBIGUOUS";
  resolutionSource: ResolutionSource | null;
  // Present ONLY when a HUMAN_REVIEWED coastal-zone source config produced a
  // trusted INSIDE/OUTSIDE classification for this address's Census-matched
  // coordinates. Absent (undefined — never a persisted "UNKNOWN") whenever:
  // geography didn't match at all, Census returned no usable coordinates,
  // the configured source is not (yet) HUMAN_REVIEWED, or the GIS provider
  // itself returned UNKNOWN/ERROR (including a timeout). See
  // lib/geo/applicability-facts.ts for the persistence contract this feeds
  // — lib/submissions/apply-jurisdiction-resolution.ts upserts a
  // SubmissionApplicabilityFact row from this field, or writes nothing.
  coastalZoneFact?: { factValue: CoastalZoneFactValue; source: ApplicabilityFactSource };
};

const UNRESOLVED_OUTCOME: SubmissionResolutionOutcome = {
  resolvedJurisdictionId: null,
  resolutionStatus: "UNRESOLVED",
  resolutionSource: null,
};

// Only a HUMAN_REVIEWED source config may ever produce a trusted fact —
// mirrors resolveMappedJurisdiction()'s identical HUMAN_REVIEWED gate for
// AHJ mappings (lib/geo/mappings.ts). A PROVISIONAL config's query is never
// even attempted — reviewStatus is checked-in server code, never a
// client-controlled value, so this gate can never be bypassed by a request.
// Absent coordinates (Census returned no usable match-level coordinate, or
// geography didn't match) short-circuits before any network call.
async function resolveCoastalZoneFact(
  coordinates: Coordinates | undefined,
  sourceConfig: CoastalZoneSourceConfig
): Promise<SubmissionResolutionOutcome["coastalZoneFact"]> {
  if (!coordinates) return undefined;
  if (sourceConfig.reviewStatus !== "HUMAN_REVIEWED") return undefined;

  const result = await resolveCoastalZoneStatus(coordinates, sourceConfig);
  if (result.status === "INSIDE" || result.status === "OUTSIDE") {
    return { factValue: result.status, source: sourceConfig.source };
  }
  // UNKNOWN or ERROR (including a timeout) — never persisted, never
  // distinguished further here; both mean "no trusted fact."
  return undefined;
}

// `mappings` defaults to the real checked-in registry — the parameter exists
// only so tests can inject a synthetic ambiguous-mapping scenario without
// touching the production AHJ_MAPPINGS registry (which currently has a
// single entry and therefore cannot itself produce AMBIGUOUS).
//
// `coastalZoneSource` defaults to the real checked-in production
// COASTAL_ZONE_SOURCE config — the parameter exists only so tests can inject
// a synthetic PROVISIONAL variant to prove the HUMAN_REVIEWED trust gate
// above, without ever making an untrusted config reachable from production.
export async function resolveSubmissionJurisdiction(
  address: string,
  mappings: readonly AhjMapping[] = AHJ_MAPPINGS,
  coastalZoneSource: CoastalZoneSourceConfig = COASTAL_ZONE_SOURCE
): Promise<SubmissionResolutionOutcome> {
  const geoResult = await resolveGeographyFromAddress(address);
  if (geoResult.status !== "MATCHED") return UNRESOLVED_OUTCOME;

  const { geography } = geoResult;
  const coastalZoneFact = await resolveCoastalZoneFact(geography.coordinates, coastalZoneSource);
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
      coastalZoneFact,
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
      coastalZoneFact,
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
      coastalZoneFact,
    };
  }

  return { ...UNRESOLVED_OUTCOME, coastalZoneFact };
}
