// ---------------------------------------------------------------------------
// Live government GIS point-classification adapter for the California
// Coastal Act Coastal Zone boundary (Commit 2). Server-side only by the same
// convention as census-provider.ts (loadable by both the Next.js bundler and
// the plain `tsx`-executed worker process — no "server-only" marker). Never
// logs coordinates, the request URL, or the raw ArcGIS response payload, and
// never exposes the raw response object or a raw provider error outside this
// module — callers only ever see the small CoastalZoneLookupResult shape
// below.
//
// This is intentionally a conservative SCREENING fact, not a formal
// California Coastal Commission boundary determination — see
// coastal-zone-source.ts's header comment. Point classification only (no
// parcel/APN infrastructure); a near-edge/ambiguous provider signal fails
// closed to UNKNOWN, never OUTSIDE.
// ---------------------------------------------------------------------------

import type { Coordinates } from "./types";
import type { CoastalZoneSourceConfig } from "./coastal-zone-source";
import { COASTAL_ZONE_SOURCE } from "./coastal-zone-source";

// Mirrors census-provider.ts's REQUEST_TIMEOUT_MS exactly (same 5000ms
// pattern via AbortSignal.timeout()) — no retries in this first slice.
const REQUEST_TIMEOUT_MS = 5000;

export type CoastalZoneLookupResult =
  | { status: "INSIDE" }
  | { status: "OUTSIDE" }
  | { status: "UNKNOWN" }
  | { status: "ERROR" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// Pure parser — no network access, safe to unit test directly against
// mocked/synthetic ArcGIS-shaped response objects (mirrors census-
// provider.ts's parseCensusGeocoderResponse() export-site convention).
//
// Zero-features semantics (see this milestone's completed research pass):
// zero returned features is trusted as OUTSIDE only when the response
// parsed successfully, carries no ArcGIS error object, and its `features`
// array is a genuinely complete result (no exceededTransferLimit/truncation
// signal). Any ambiguity — a non-object body, an ArcGIS error object, a
// missing/non-array `features`, or a transfer-limit/truncation signal —
// fails closed to ERROR/UNKNOWN, never OUTSIDE. A non-empty `features` array
// is trusted as INSIDE regardless of a truncation signal: truncation only
// means not every intersecting feature was necessarily returned, never that
// the at-least-one intersecting feature already returned is untrustworthy.
export function parseCoastalZoneArcgisResponse(raw: unknown): CoastalZoneLookupResult {
  if (!isRecord(raw)) return { status: "ERROR" };

  // An ArcGIS REST error object (e.g. { error: { code, message } }) means
  // the query did not complete successfully — never conflate with a
  // legitimate zero-feature result.
  if ("error" in raw) return { status: "ERROR" };

  const features = raw.features;
  if (!Array.isArray(features)) return { status: "ERROR" };

  if (features.length > 0) return { status: "INSIDE" };

  // Zero features. Only OUTSIDE when there is no truncation/transfer-limit
  // signal that could make this already-empty result incomplete.
  if (raw.exceededTransferLimit === true) return { status: "UNKNOWN" };

  return { status: "OUTSIDE" };
}

// Point-intersection query against the polygon FeatureServer layer —
// transient lon/lat only (never the user's address), no full polygon
// geometry requested, minimal outFields needed only to establish
// intersection. `${config.endpoint}/query` matches the standard ArcGIS
// FeatureServer/{layerId}/query REST convention.
function buildQueryUrl(config: CoastalZoneSourceConfig, coordinates: Coordinates): string {
  const url = new URL(`${config.endpoint}/query`);
  url.searchParams.set("geometry", JSON.stringify({ x: coordinates.longitude, y: coordinates.latitude }));
  url.searchParams.set("geometryType", "esriGeometryPoint");
  url.searchParams.set("inSR", "4326");
  url.searchParams.set("spatialRel", "esriSpatialRelIntersects");
  url.searchParams.set("returnGeometry", "false");
  url.searchParams.set("outFields", "OBJECTID");
  url.searchParams.set("f", "json");
  return url.toString();
}

// Live network call — not exercised by any test in this commit except via a
// mocked global fetch (see __tests__/coastal-zone-provider.test.ts). Safe
// failure behavior: any network error, timeout, non-OK response, or
// unparseable body degrades to { status: "ERROR" }, never a thrown
// exception and never a raw error message containing coordinates or the
// request URL. `config` defaults to the real checked-in production
// COASTAL_ZONE_SOURCE; tests inject a synthetic config (e.g. a different
// endpoint, or a PROVISIONAL reviewStatus variant for trust-gate tests) —
// see resolve-submission-jurisdiction.ts for where reviewStatus is actually
// enforced as the trust boundary (this function itself does not consult
// reviewStatus; it only executes the query it's given).
export async function resolveCoastalZoneStatus(
  coordinates: Coordinates,
  config: CoastalZoneSourceConfig = COASTAL_ZONE_SOURCE
): Promise<CoastalZoneLookupResult> {
  let response: Response;
  try {
    response = await fetch(buildQueryUrl(config, coordinates), {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return { status: "ERROR" };
  }

  if (!response.ok) return { status: "ERROR" };

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { status: "ERROR" };
  }

  return parseCoastalZoneArcgisResponse(body);
}
