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
// Numeric Census FIPS codes for California / Los Angeles County / the
// Marina del Rey CDP specifically were NOT available during this
// milestone's research pass (only structured NAME-level geography facts
// were confirmed via a completed, real Census Geocoder query, plus official
// LA County source documents). Per explicit data-availability guidance for
// this milestone, this mapping's selector therefore uses the confirmed
// NAME-based structured fields below — county name, CDP name, and the
// confirmed ABSENCE of an incorporated-place match — rather than inventing
// numeric FIPS values. These are still server-controlled, structured
// geography facts returned by the provider's parsed response object
// (ResolvedGeography), not the user's raw address/postal-city input string,
// so this satisfies the "prefer identifiers over display-string matching"
// intent even without numeric FIPS enrichment. Numeric FIPS enrichment
// (adding stateFips/countyFips/censusDesignatedPlaceFips to the selector
// once sourced) is a documented future improvement, not a blocker for this
// pilot mapping.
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
    stateName: "California",
    countyName: "Los Angeles County",
    censusDesignatedPlaceName: "Marina del Rey CDP",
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

export const AHJ_MAPPINGS: readonly AhjMapping[] = [MARINA_DEL_REY_LA_COUNTY_MAPPING];

// Fail fast at import time rather than shipping a silently malformed
// mapping registry (mirrors lib/rules/california-building-adu.ts's
// import-time validateRulePack() call).
const mappingErrors = validateAhjMappingRegistry(AHJ_MAPPINGS);
if (mappingErrors.length > 0) {
  throw new Error(`Invalid AHJ mapping registry: ${mappingErrors.join("; ")}`);
}
