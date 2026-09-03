import type { AhjMapping, ResolvedGeography } from "../types";

// Synthetic/sanitized fixtures only — no real addresses, no raw provider
// payloads. Structural facts below (unincorporated Marina del Rey CDP with
// an entirely absent "Incorporated Places" layer; incorporated Santa Monica
// WITH an "Incorporated Places" match; same county in both) reflect the
// real confirmed Census Geocoder response structure from this milestone's
// completed research pass, reduced to the ResolvedGeography contract this
// codebase actually consumes — not raw provider JSON, not real request
// data.

// Confirmed real geography facts for the Marina del Rey pilot (see
// lib/geo/mappings.ts for full source citations).
export const MARINA_DEL_REY_GEOGRAPHY: ResolvedGeography = {
  stateName: "California",
  countyName: "Los Angeles County",
  censusDesignatedPlaceName: "Marina del Rey CDP",
  // incorporatedPlaceName intentionally omitted — models the confirmed
  // ABSENT "Incorporated Places" key for genuinely unincorporated territory.
};

// Control case: same county, WITH a confirmed incorporated-place match.
export const SANTA_MONICA_GEOGRAPHY: ResolvedGeography = {
  stateName: "California",
  countyName: "Los Angeles County",
  incorporatedPlaceName: "Santa Monica city",
};

export const WRONG_COUNTY_GEOGRAPHY: ResolvedGeography = {
  stateName: "California",
  countyName: "Orange County",
  censusDesignatedPlaceName: "Marina del Rey CDP",
};

export const WRONG_CDP_GEOGRAPHY: ResolvedGeography = {
  stateName: "California",
  countyName: "Los Angeles County",
  censusDesignatedPlaceName: "Some Other CDP",
};

export const OTHER_STATE_GEOGRAPHY: ResolvedGeography = {
  stateName: "Texas",
  countyName: "Travis County",
};

// Test-only PROVISIONAL mapping fixture — clearly synthetic, not real LA
// County content. Matches MARINA_DEL_REY_GEOGRAPHY's selector shape so
// PROVISIONAL-vs-HUMAN_REVIEWED gating can be proven directly.
export const FIXTURE_PROVISIONAL_MAPPING: AhjMapping = {
  id: "ahj:test-fixture:provisional-example",
  jurisdictionId: "us-ca-los-angeles-county",
  displayName: "Test Fixture Mapping — Provisional (not real LA County content)",
  selector: {
    stateName: "California",
    countyName: "Los Angeles County",
    censusDesignatedPlaceName: "Marina del Rey CDP",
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
    stateName: "California",
    countyName: "Los Angeles County",
    censusDesignatedPlaceName: "Marina del Rey CDP",
    requiresIncorporatedPlace: false,
  },
  sourceName: "Test Fixture Source",
  sourceUrl: "https://permits.lacounty.gov/permits/building-and-safety/",
  reviewStatus: "HUMAN_REVIEWED",
};
