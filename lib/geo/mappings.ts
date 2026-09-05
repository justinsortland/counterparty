import type { AhjMapping } from "./types";
import { validateAhjMappingRegistry } from "./validate-mapping";

// ---------------------------------------------------------------------------
// Checked-in, human-reviewed AHJ (authority-having-jurisdiction) mappings.
// Pure data — no DB model, no live retrieval. Only HUMAN_REVIEWED entries
// here are ever eligible for a trusted resolution (see
// resolve-mapped-jurisdiction.ts). Foundation only in this commit — not
// wired into submission create/edit or the worker yet (Commit 2).
//
// Selector strategy — Marina del Rey pilot mapping (read before editing):
// This mapping's selector uses verified numeric Census FIPS component codes
// for California / Los Angeles County / the Marina del Rey CDP as the
// load-bearing match — never the *Name display fields (see the FIPS
// convention note on ResolvedGeography/AhjGeographicSelector in types.ts:
// these are component-level codes, e.g. county "037" not full GEOID
// "06037"). California state FIPS "06", Los Angeles County FIPS "037", and
// Marina del Rey CDP FIPS "45806" have been verified against official U.S.
// Census sources, together with the confirmed ABSENCE of an
// incorporated-place match for this address (requiresIncorporatedPlace:
// false below). The county/CDP NAME fields elsewhere on ResolvedGeography
// remain useful for diagnostics/display but play no role in this selector.
// ---------------------------------------------------------------------------

// Los Angeles County, CA -> canonical local AHJ identity `us-ca-los-angeles-
// county`, restricted to the confirmed unincorporated Marina del Rey CDP
// case. Confirmed via a completed, real Census Geocoder query against a
// public-park address (Burton Chace Park, Marina del Rey) returning county
// "Los Angeles County", CDP "Marina del Rey CDP", and an entirely ABSENT
// "Incorporated Places" key (genuinely unincorporated territory) — see
// requiresIncorporatedPlace: false below, which encodes that same
// structural absence as this mapping's unincorporated invariant, not merely
// an incidental county/CDP name match.
export const MARINA_DEL_REY_LA_COUNTY_MAPPING: AhjMapping = {
  id: "ahj:us-ca-los-angeles-county:marina-del-rey",
  jurisdictionId: "us-ca-los-angeles-county",
  displayName: "Los Angeles County (unincorporated — Marina del Rey)",
  selector: {
    stateFips: "06",
    countyFips: "037",
    censusDesignatedPlaceFips: "45806",
    requiresIncorporatedPlace: false,
  },
  sourceName: "Los Angeles County Public Works — Building and Safety",
  // Confirmed, fetched, real official LA County source URL directly
  // supporting the AHJ claim itself: LA County Public Works issues permits
  // for unincorporated LA County property. Two further confirmed official
  // sources corroborate the underlying unincorporated-territory fact (not
  // linked here since a mapping carries one primary sourceUrl, mirroring
  // JurisdictionRule's single sourceUrl convention in lib/rules/types.ts):
  // https://planning.lacounty.gov/faqs/ (LA County Dept. of Regional
  // Planning FAQ on unincorporated communities/mailing addresses) and
  // https://file.lacounty.gov/SDSInter/lac/1195189_UAAnnualReport-
  // MarinadelReyFY23-24.pdf (official Unincorporated Communities Annual
  // Report tracking Marina del Rey as an Unincorporated Area).
  sourceUrl: "https://permits.lacounty.gov/permits/building-and-safety/",
  reviewStatus: "HUMAN_REVIEWED",
};

// Los Angeles County, CA -> canonical local AHJ identity `us-ca-los-angeles-
// county`, second confirmed unincorporated case (East Los Angeles CDP).
// East Los Angeles is an unincorporated community/CDP of Los Angeles
// County, not a part of the City of Los Angeles, confirmed via: (1) LA
// County's own "Unincorporated Area Services" page, which explicitly names
// East Los Angeles as an unincorporated community; and (2) a dedicated LA
// County Department of Public Works / Building & Safety East Los Angeles
// field office (sourceUrl below), which issues building permits for this
// area. A live Census Geocoder query against the East Los Angeles Library
// (4837 E 3rd St, Los Angeles, CA 90022 — a public library, not a private
// residence) returned state FIPS "06", county FIPS "037", CDP FIPS "20802",
// and an entirely ABSENT "Incorporated Places" key — see
// requiresIncorporatedPlace: false below, the same structural
// unincorporated invariant as the Marina del Rey mapping above. The
// mailing/postal city string "Los Angeles" returned alongside this address
// is explicitly NOT load-bearing here and must never, by itself, produce a
// City of Los Angeles classification — this selector matches purely on the
// FIPS identifiers above, exactly mirroring the Marina del Rey mapping's
// convention.
export const EAST_LOS_ANGELES_LA_COUNTY_MAPPING: AhjMapping = {
  id: "ahj:us-ca-los-angeles-county:east-los-angeles",
  jurisdictionId: "us-ca-los-angeles-county",
  displayName: "Los Angeles County (unincorporated — East Los Angeles)",
  selector: {
    stateFips: "06",
    countyFips: "037",
    censusDesignatedPlaceFips: "20802",
    requiresIncorporatedPlace: false,
  },
  sourceName: "Los Angeles County Public Works — East Los Angeles Building and Safety Office",
  sourceUrl:
    "https://locator.lacounty.gov/lac/Location/3175171/los-angeles-county-department-of-public-works---east-los-angeles-building-and-safety-office",
  reviewStatus: "HUMAN_REVIEWED",
};

export const AHJ_MAPPINGS: readonly AhjMapping[] = [
  MARINA_DEL_REY_LA_COUNTY_MAPPING,
  EAST_LOS_ANGELES_LA_COUNTY_MAPPING,
];

// Fail fast at import time rather than shipping a silently malformed
// mapping registry (mirrors lib/rules/california-building-adu.ts's
// import-time validateRulePack() call).
const mappingErrors = validateAhjMappingRegistry(AHJ_MAPPINGS);
if (mappingErrors.length > 0) {
  throw new Error(`Invalid AHJ mapping registry: ${mappingErrors.join("; ")}`);
}

// ---------------------------------------------------------------------------
// Confirmable-local-AHJ semantics (Commit 3) — a JurisdictionId is
// user-confirmable via the local confirmation action
// (lib/submissions/confirm-jurisdiction.ts) iff it appears as a mapping's
// jurisdictionId in THIS checked-in registry — deliberately not a generic
// "contains county" string test on the id itself. State-level identities
// (e.g. "us-ca", produced by lib/geo/state.ts, which never draws from this
// registry) are therefore never confirmable through this path. A future
// local JurisdictionId becomes confirmable simply by adding a mapping entry
// here — no other code needs to change.
export function isConfirmableLocalJurisdiction(jurisdictionId: string): boolean {
  return AHJ_MAPPINGS.some((mapping) => mapping.jurisdictionId === jurisdictionId);
}

// Looked up by jurisdictionId (not mapping id) — used by display/source-link
// helpers (lib/submissions/jurisdiction-display.ts) that only ever have a
// Submission's resolvedJurisdictionId on hand, never the mapping's own id.
export function findAhjMappingByJurisdictionId(jurisdictionId: string): AhjMapping | undefined {
  return AHJ_MAPPINGS.find((mapping) => mapping.jurisdictionId === jurisdictionId);
}
