// US Census Geocoder implementation of the geography-resolution contract
// (types.ts). No API key required. Server-side only by convention (never
// imported from a client component) — no "server-only" marker package here,
// matching lib/documents/extract-pdf.ts's rationale: this module may also
// be loaded by the plain `tsx`-executed worker process (scripts/review-
// worker.ts), which has no Next.js bundler in the loop, and "server-only"
// throws unconditionally outside bundler-managed resolution. This file
// carries no secrets.
//
// NOT called from submission create/edit, the worker, or any test in this
// commit — this establishes the implementation only; runtime lifecycle
// wiring is a later commit. Never logs the address, the request URL (which
// embeds the address), or the raw response payload. Never persists the raw
// provider response — only the small ResolvedGeography shape a caller
// derives from it is ever meant to flow further into the application.

import type { GeographyResolutionResult, ResolvedGeography } from "./types";

const CENSUS_GEOCODER_URL = "https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress";
// Public Census Geocoder benchmark/vintage identifiers (not secrets) — pin
// explicitly rather than relying on the provider's "current" default, so a
// future Census-side default change can't silently alter parsing behavior.
const CENSUS_BENCHMARK = "Public_AR_Current";
const CENSUS_VINTAGE = "Current_Current";
const REQUEST_TIMEOUT_MS = 5000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// First array entry, if `value` is a non-empty array of objects — models
// the Census Geocoder's per-layer geography arrays (e.g. "States",
// "Counties"), where an entirely absent/empty array is the documented
// signal for "no match at this layer" (see the unincorporated-place
// handling above).
function firstEntry(value: unknown): Record<string, unknown> | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const entry = value[0];
  return isRecord(entry) ? entry : undefined;
}

function stringField(entry: Record<string, unknown>, key: string): string | undefined {
  const value = entry[key];
  return typeof value === "string" ? value : undefined;
}

// Pure parser — no network access, safe to unit test directly against
// mocked/synthetic fixture objects shaped like the real documented Census
// Geocoder response. Exported for testability (mirrors the export-site
// convention used elsewhere in this repo, e.g. extractedPagesFromRow in
// lib/jobs/process-review-job.ts).
export function parseCensusGeocoderResponse(raw: unknown): GeographyResolutionResult {
  if (!isRecord(raw)) return { status: "ERROR" };

  const result = raw.result;
  if (!isRecord(result)) return { status: "ERROR" };

  const addressMatches = result.addressMatches;
  if (!Array.isArray(addressMatches)) return { status: "ERROR" };
  if (addressMatches.length === 0) return { status: "NO_MATCH" };

  const firstMatch = addressMatches[0];
  if (!isRecord(firstMatch)) return { status: "ERROR" };

  const geographies = firstMatch.geographies;
  if (!isRecord(geographies)) return { status: "ERROR" };

  const stateEntry = firstEntry(geographies["States"]);
  const countyEntry = firstEntry(geographies["Counties"]);
  const incorporatedPlaceEntry = firstEntry(geographies["Incorporated Places"]);
  const cdpEntry = firstEntry(geographies["Census Designated Places"]);

  const stateName = stateEntry ? stringField(stateEntry, "NAME") : undefined;
  const countyName = countyEntry ? stringField(countyEntry, "NAME") : undefined;
  const stateFips = stateEntry ? stringField(stateEntry, "STATE") : undefined;
  const countyFips = countyEntry ? stringField(countyEntry, "COUNTY") : undefined;

  // Without a usable state/county name AND FIPS component there is nothing
  // safe to match an AHJ mapping against — treated as a parse error, never
  // a partial ResolvedGeography (see the "missing state"/"missing county"
  // tests). FIPS is the load-bearing identifier for matching; the names are
  // required alongside it for diagnostics/display only.
  if (!stateName || !countyName || !stateFips || !countyFips) return { status: "ERROR" };

  const geography: ResolvedGeography = {
    stateName,
    countyName,
    stateFips,
    countyFips,
    incorporatedPlaceName: incorporatedPlaceEntry ? stringField(incorporatedPlaceEntry, "NAME") : undefined,
    incorporatedPlaceFips: incorporatedPlaceEntry ? stringField(incorporatedPlaceEntry, "PLACE") : undefined,
    censusDesignatedPlaceName: cdpEntry ? stringField(cdpEntry, "NAME") : undefined,
    censusDesignatedPlaceFips: cdpEntry ? stringField(cdpEntry, "PLACE") : undefined,
  };

  return { status: "MATCHED", geography };
}

function buildRequestUrl(address: string): string {
  const url = new URL(CENSUS_GEOCODER_URL);
  url.searchParams.set("address", address);
  url.searchParams.set("benchmark", CENSUS_BENCHMARK);
  url.searchParams.set("vintage", CENSUS_VINTAGE);
  url.searchParams.set("format", "json");
  return url.toString();
}

// Live network call — not exercised by any test in this commit (tests only
// call parseCensusGeocoderResponse() above against fixtures). Safe failure
// behavior: any network error, timeout, non-OK response, or unparseable
// body degrades to { status: "ERROR" }, never a thrown exception and never
// a raw error message containing the address or request URL.
export async function resolveGeographyFromAddress(address: string): Promise<GeographyResolutionResult> {
  let response: Response;
  try {
    response = await fetch(buildRequestUrl(address), {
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

  return parseCensusGeocoderResponse(body);
}
