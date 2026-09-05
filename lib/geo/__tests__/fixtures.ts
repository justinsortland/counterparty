import type { AhjMapping, ResolvedGeography } from "../types";

// Synthetic/sanitized fixtures only — no real addresses, no raw provider
// payloads. Structural facts below (unincorporated Marina del Rey CDP with
// an entirely absent "Incorporated Places" layer; incorporated Santa Monica
// WITH an "Incorporated Places" match; same county in both) reflect the
// real confirmed Census Geocoder response structure from this milestone's
// completed research pass, reduced to the ResolvedGeography contract this
// codebase actually consumes — not raw provider JSON, not real request
// data.
//
// FIPS values below use the same component-level convention as
// ResolvedGeography/AhjGeographicSelector (see types.ts): 2-digit state,
// 3-digit county-within-state, 5-digit place-within-state. California
// "06", Los Angeles County "037", Marina del Rey CDP "45806", and Santa
// Monica city "70000" are the verified, authoritative values for this
// milestone. "Wrong" fixtures below use obviously-synthetic sentinel codes
// (e.g. "99"/"999"/"99999") that are deliberately fake, not asserted real
// FIPS for any other place.

// Confirmed real geography facts for the Marina del Rey pilot (see
// lib/geo/mappings.ts for full source citations).
export const MARINA_DEL_REY_GEOGRAPHY: ResolvedGeography = {
  stateName: "California",
  countyName: "Los Angeles County",
  stateFips: "06",
  countyFips: "037",
  censusDesignatedPlaceName: "Marina del Rey CDP",
  censusDesignatedPlaceFips: "45806",
  // incorporatedPlaceName/-Fips intentionally omitted — models the
  // confirmed ABSENT "Incorporated Places" key for genuinely unincorporated
  // territory.
};

// Control case: same county, WITH a confirmed incorporated-place match.
export const SANTA_MONICA_GEOGRAPHY: ResolvedGeography = {
  stateName: "California",
  countyName: "Los Angeles County",
  stateFips: "06",
  countyFips: "037",
  incorporatedPlaceName: "Santa Monica city",
  incorporatedPlaceFips: "70000",
};

// Same names as the real Marina del Rey pilot mapping, but a deliberately
// wrong (synthetic, non-real) countyFips — proves the selector cannot be
// rescued by correct display names when the load-bearing FIPS is wrong.
export const MARINA_DEL_REY_GEOGRAPHY_WRONG_COUNTY_FIPS: ResolvedGeography = {
  ...MARINA_DEL_REY_GEOGRAPHY,
  countyFips: "999",
};

// Same names as the real Marina del Rey pilot mapping, but a deliberately
// wrong (synthetic, non-real) censusDesignatedPlaceFips.
export const MARINA_DEL_REY_GEOGRAPHY_WRONG_CDP_FIPS: ResolvedGeography = {
  ...MARINA_DEL_REY_GEOGRAPHY,
  censusDesignatedPlaceFips: "99999",
};

export const WRONG_COUNTY_GEOGRAPHY: ResolvedGeography = {
  stateName: "California",
  countyName: "Orange County",
  stateFips: "06",
  countyFips: "999",
  censusDesignatedPlaceName: "Marina del Rey CDP",
  censusDesignatedPlaceFips: "45806",
};

export const WRONG_CDP_GEOGRAPHY: ResolvedGeography = {
  stateName: "California",
  countyName: "Los Angeles County",
  stateFips: "06",
  countyFips: "037",
  censusDesignatedPlaceName: "Some Other CDP",
  censusDesignatedPlaceFips: "99999",
};

export const OTHER_STATE_GEOGRAPHY: ResolvedGeography = {
  stateName: "Texas",
  countyName: "Travis County",
  stateFips: "99",
  countyFips: "999",
};

// Confirmed real geography facts for the East Los Angeles CDP (second
// confirmed unincorporated LA County case — see lib/geo/mappings.ts for
// full source citations). Same structural shape as Marina del Rey: no
// incorporated-place FIPS.
export const EAST_LOS_ANGELES_GEOGRAPHY: ResolvedGeography = {
  stateName: "California",
  countyName: "Los Angeles County",
  stateFips: "06",
  countyFips: "037",
  censusDesignatedPlaceName: "East Los Angeles CDP",
  censusDesignatedPlaceFips: "20802",
  // incorporatedPlaceName/-Fips intentionally omitted — same confirmed
  // ABSENT "Incorporated Places" structural fact as Marina del Rey.
};

// Same names as the real East Los Angeles mapping, but a deliberately wrong
// (synthetic, non-real) censusDesignatedPlaceFips — proves the selector
// cannot be rescued by correct display names when the load-bearing FIPS is
// wrong.
export const EAST_LOS_ANGELES_GEOGRAPHY_WRONG_CDP_FIPS: ResolvedGeography = {
  ...EAST_LOS_ANGELES_GEOGRAPHY,
  censusDesignatedPlaceFips: "99999",
};

// Test-only PROVISIONAL mapping fixture — clearly synthetic, not real LA
// County content. Matches MARINA_DEL_REY_GEOGRAPHY's selector shape so
// PROVISIONAL-vs-HUMAN_REVIEWED gating can be proven directly.
export const FIXTURE_PROVISIONAL_MAPPING: AhjMapping = {
  id: "ahj:test-fixture:provisional-example",
  jurisdictionId: "us-ca-los-angeles-county",
  displayName: "Test Fixture Mapping — Provisional (not real LA County content)",
  selector: {
    stateFips: "06",
    countyFips: "037",
    censusDesignatedPlaceFips: "45806",
    requiresIncorporatedPlace: false,
  },
  sourceName: "Test Fixture Source",
  sourceUrl: "https://planning.lacounty.gov/faqs/",
  reviewStatus: "PROVISIONAL",
};

// Test-only second HUMAN_REVIEWED mapping fixture that matches the same
// geography as the real pilot mapping — used only to prove ambiguity
// detection (never checked in as a real mapping in mappings.ts).
export const FIXTURE_DUPLICATE_HUMAN_REVIEWED_MAPPING: AhjMapping = {
  id: "ahj:test-fixture:duplicate-human-reviewed",
  jurisdictionId: "us-ca",
  displayName: "Test Fixture Mapping — Duplicate Human Reviewed (not real content)",
  selector: {
    stateFips: "06",
    countyFips: "037",
    censusDesignatedPlaceFips: "45806",
    requiresIncorporatedPlace: false,
  },
  sourceName: "Test Fixture Source",
  sourceUrl: "https://permits.lacounty.gov/permits/building-and-safety/",
  reviewStatus: "HUMAN_REVIEWED",
};
