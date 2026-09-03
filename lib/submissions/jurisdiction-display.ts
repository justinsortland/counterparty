// ---------------------------------------------------------------------------
// Pure, server-controlled display helpers for a Submission's resolved AHJ
// (authority-having-jurisdiction) state (Commit 3). Never expose raw
// JurisdictionId strings (e.g. "us-ca-los-angeles-county"), raw
// ResolutionStatus enum values, raw resolutionSource machine identifiers, or
// FIPS codes to the UI — this module is the single place that translates
// those trusted-but-internal identifiers into plain product language. An
// unknown/corrupt resolvedJurisdictionId (should not occur from the
// resolver's own code paths, but historical/corrupt data must never crash or
// display as a trusted authority) degrades to UNKNOWN, same treatment as a
// missing id.
// ---------------------------------------------------------------------------

import type { ResolutionStatus } from "@prisma/client";
// Relative imports (not "@/...") for lib/geo/ dependencies — this module's
// display tests exercise it directly/unmocked, and this repo's vitest setup
// has no alias resolution for the "@/..." specifier itself (see the same
// note in lib/submissions/__tests__/update-submission.test.ts).
import { findAhjMappingByJurisdictionId, isConfirmableLocalJurisdiction } from "../geo/mappings";
import { isAllowedAhjSourceUrl } from "../geo/source-url";
import { RESOLUTION_SOURCES, type ResolutionSource } from "../geo/resolution";

// State-level identity display names — deliberately NOT the AhjMapping
// registry (state identity is produced by lib/geo/state.ts, which never
// participates in AHJ_MAPPINGS). Grows only as real states are onboarded,
// mirroring lib/geo/state.ts's own registry-growth convention.
const STATE_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  "us-ca": "California",
};

// Local AHJ display names reuse the checked-in, human-reviewed
// AhjMapping.displayName (e.g. "Los Angeles County (unincorporated — Marina
// del Rey)") rather than duplicating local naming logic here — see
// AhjMapping's doc comment in lib/geo/types.ts. Falls back to the state
// registry, then to null (unknown/corrupt id) — never a raw Census
// place-name string and never the raw id itself.
function getJurisdictionDisplayName(jurisdictionId: string): string | null {
  const mapping = findAhjMappingByJurisdictionId(jurisdictionId);
  if (mapping) return mapping.displayName;
  return STATE_DISPLAY_NAMES[jurisdictionId] ?? null;
}

export type JurisdictionDisplay =
  | { status: "UNRESOLVED" }
  | { status: "STATE_RESOLVED"; displayName: string }
  | { status: "LOCAL_SUGGESTED"; displayName: string; jurisdictionId: string }
  | { status: "LOCAL_CONFIRMED"; displayName: string; jurisdictionId: string }
  | { status: "AMBIGUOUS" }
  | { status: "UNKNOWN" };

// Pure — no DB access. Mirrors Submission.resolvedJurisdictionId /
// resolutionStatus verbatim; callers pass exactly what was read from the
// row, including historical rows defaulted to UNRESOLVED/null.
export function formatJurisdictionDisplay(
  resolvedJurisdictionId: string | null,
  resolutionStatus: ResolutionStatus
): JurisdictionDisplay {
  if (resolutionStatus === "UNRESOLVED") return { status: "UNRESOLVED" };
  if (resolutionStatus === "AMBIGUOUS") return { status: "AMBIGUOUS" };

  if (!resolvedJurisdictionId) return { status: "UNKNOWN" };
  const displayName = getJurisdictionDisplayName(resolvedJurisdictionId);
  if (!displayName) return { status: "UNKNOWN" };

  if (resolutionStatus === "USER_CONFIRMED") {
    return { status: "LOCAL_CONFIRMED", displayName, jurisdictionId: resolvedJurisdictionId };
  }

  // resolutionStatus === "RESOLVED" here — a state-level identity (e.g.
  // "us-ca") is a real, successful resolution outcome but never itself a
  // confirmable local candidate (see isConfirmableLocalJurisdiction).
  return isConfirmableLocalJurisdiction(resolvedJurisdictionId)
    ? { status: "LOCAL_SUGGESTED", displayName, jurisdictionId: resolvedJurisdictionId }
    : { status: "STATE_RESOLVED", displayName };
}

// Friendly, non-machine-readable provenance labels only — never the raw
// ResolutionSource string ("census", "census+curated-mapping",
// "user-confirmed"). An unrecognized/corrupt value degrades to null (no
// label rendered) rather than falling back to showing the raw string.
const RESOLUTION_SOURCE_LABELS: Readonly<Record<ResolutionSource, string>> = {
  census: "Resolved from U.S. Census geography",
  "census+curated-mapping": "Matched to a reviewed Counterparty AHJ mapping",
  "user-confirmed": "Confirmed by user",
};

export function formatResolutionSourceLabel(resolutionSource: string | null): string | null {
  if (!resolutionSource) return null;
  if (!(RESOLUTION_SOURCES as readonly string[]).includes(resolutionSource)) return null;
  return RESOLUTION_SOURCE_LABELS[resolutionSource as ResolutionSource];
}

// Restrained "Authority source" link — sourced ONLY from the checked-in
// mapping's own server-controlled sourceUrl (never Census output, never
// client input), and only rendered when it independently passes the same
// HTTPS official-domain allowlist check the mapping registry validates
// against at import time (defense in depth against a future malformed
// mapping edit).
export function getJurisdictionSourceLink(
  jurisdictionId: string
): { sourceName: string; sourceUrl: string } | null {
  const mapping = findAhjMappingByJurisdictionId(jurisdictionId);
  if (!mapping) return null;
  if (!isAllowedAhjSourceUrl(mapping.sourceUrl)) return null;
  return { sourceName: mapping.sourceName, sourceUrl: mapping.sourceUrl };
}
