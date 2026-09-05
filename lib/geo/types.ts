// ---------------------------------------------------------------------------
// Address -> jurisdiction/AHJ resolution — provider-independent geography
// contract. lib/geo/ is a distinct concept from lib/rules/ (rule-pack
// applicability): this directory resolves an address to a canonical
// JurisdictionId (lib/rules/types.ts) via structured geography facts and a
// checked-in, human-reviewed AHJ mapping — it does not select or gate any
// rule-pack content.
// ---------------------------------------------------------------------------

import type { JurisdictionId, RuleReviewStatus } from "../rules/types";

// Small, provider-independent geography contract. A real provider's raw
// response shape (see census-provider.ts for the US Census Geocoder) is
// parsed into this shape and never leaks further into the application —
// swapping providers later means writing a new parser into this same shape,
// not touching AHJ mapping/state-resolution logic below.
//
// FIPS convention: every *Fips field below is a Census COMPONENT-level FIPS
// code taken verbatim from a provider response's STATE/COUNTY/PLACE fields
// (never a full GEOID, and never invented/hardcoded by this codebase):
//   stateFips                 2-digit state FIPS (California = "06")
//   countyFips                3-digit county-within-state FIPS component
//                              (Los Angeles County = "037", NOT the 5-digit
//                              county GEOID "06037")
//   censusDesignatedPlaceFips /
//   incorporatedPlaceFips     5-digit place-within-state FIPS component
//                              (Marina del Rey CDP = "45806", Santa Monica
//                              city = "70000" — NOT the 7-digit place GEOID)
// FIPS fields are the load-bearing, trusted identifiers for AHJ matching
// (see resolve-mapped-jurisdiction.ts). stateName/countyName/
// incorporatedPlaceName/censusDesignatedPlaceName are carried alongside for
// diagnostics/display/provider-normalization only and must never determine
// a trusted match — see the "names cannot rescue wrong identifiers" tests
// in lib/geo/__tests__/resolve-mapped-jurisdiction.test.ts.
//
// stateName/countyName/stateFips/countyFips are required: without them
// there is nothing usable to match an AHJ mapping against, so a provider
// response missing any of the four is treated as a parse ERROR (see
// census-provider.ts), never a partial ResolvedGeography.
//
// incorporatedPlaceName/-Fips being `undefined` specifically models a real
// confirmed structural fact about the Census Geocoder's response: for
// genuinely unincorporated territory, the "Incorporated Places" key is
// OMITTED from the response entirely (not present-with-an-empty-array) —
// see the unincorporated-invariant tests in lib/geo/__tests__/.
//
// Plain lat/lon pair — no CRS field, since every producer/consumer in this
// codebase fixes WGS84 (EPSG:4326) implicitly (the Census Geocoder's
// documented coordinate system, and the GIS query's own `inSR=4326` — see
// lib/geo/coastal-zone-provider.ts). Transient only: never persisted
// anywhere (not on Submission, not on SubmissionApplicabilityFact), never
// logged, and not itself a geography-matching identifier (unlike the FIPS
// fields above, nothing in this codebase matches against a coordinate).
export type Coordinates = {
  latitude: number;
  longitude: number;
};

export type ResolvedGeography = {
  stateName: string;
  countyName: string;
  stateFips: string;
  countyFips: string;
  incorporatedPlaceName?: string;
  incorporatedPlaceFips?: string;
  censusDesignatedPlaceName?: string;
  censusDesignatedPlaceFips?: string;
  // Commit 2 (Coastal Zone applicability fact) — the Census Geocoder match's
  // own coordinate, when present and structurally valid (finite, in-range
  // lat/lon — see census-provider.ts's parser). Optional: absent whenever
  // the provider response omits it or it fails validation; every existing
  // required-field behavior above (stateName/countyName/stateFips/
  // countyFips) is completely unaffected by this field's presence/absence.
  coordinates?: Coordinates;
};

// A provider outage/parse failure must never be indistinguishable from a
// trusted "no address match" or a trusted resolution — callers (Commit 2)
// need to tell these apart to decide whether to retry, mark AMBIGUOUS-safe
// UNRESOLVED, etc.
export type GeographyResolutionResult =
  | { status: "MATCHED"; geography: ResolvedGeography }
  | { status: "NO_MATCH" }
  | { status: "ERROR" };

// ---------------------------------------------------------------------------
// Checked-in AHJ mapping — geography -> canonical local jurisdiction identity
// ---------------------------------------------------------------------------

// Structured selector, matched against ResolvedGeography's FIPS identifiers
// only (see the FIPS-convention note on ResolvedGeography above — this
// selector uses the same component-level codes, never full GEOIDs) — never
// against raw address/postal-city/free-text jurisdiction strings, and never
// against the *Name display fields. All present fields must match.
// `requiresIncorporatedPlace` implements the unincorporated invariant:
// `false` means the geography must NOT have an incorporated-place FIPS
// (the Marina del Rey/unincorporated-county case); `true` means it must;
// `undefined` means this selector doesn't care.
export type AhjGeographicSelector = {
  stateFips: string;
  countyFips: string;
  censusDesignatedPlaceFips?: string;
  requiresIncorporatedPlace?: boolean;
};

export type AhjMapping = {
  id: string;
  jurisdictionId: JurisdictionId;
  displayName: string;
  selector: AhjGeographicSelector;
  sourceName: string;
  sourceUrl: string;
  // Only HUMAN_REVIEWED mappings may ever produce a trusted resolution —
  // reuses the same two-value taxonomy as lib/rules/types.ts's
  // RuleReviewStatus (semantically identical "has a human actually checked
  // this" gate), not a redefinition.
  reviewStatus: RuleReviewStatus;
};

// Result shape designed to support Commit 2's lifecycle (RESOLVED candidate
// / AMBIGUOUS / no mapping maps to UNRESOLVED) — resolveMappedJurisdiction()
// itself is pure/read-only and persists nothing.
export type MappedJurisdictionResult =
  | { status: "RESOLVED"; jurisdictionId: JurisdictionId; mapping: AhjMapping }
  | { status: "AMBIGUOUS"; candidates: readonly AhjMapping[] }
  | { status: "NONE" };
