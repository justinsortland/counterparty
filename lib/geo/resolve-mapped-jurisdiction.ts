import type { AhjGeographicSelector, AhjMapping, MappedJurisdictionResult, ResolvedGeography } from "./types";
import { AHJ_MAPPINGS } from "./mappings";

// Matches structured geography fields only — never a raw address, postal
// city, or free-text jurisdiction string (see the raw-string anti-regression
// test in __tests__/resolve-mapped-jurisdiction.test.ts). All selector
// fields that are present must match; requiresIncorporatedPlace encodes the
// unincorporated invariant (false: geography must NOT have an
// incorporated-place match).
function matchesSelector(geography: ResolvedGeography, selector: AhjGeographicSelector): boolean {
  if (geography.stateName !== selector.stateName) return false;
  if (geography.countyName !== selector.countyName) return false;

  if (
    selector.censusDesignatedPlaceName !== undefined &&
    geography.censusDesignatedPlaceName !== selector.censusDesignatedPlaceName
  ) {
    return false;
  }

  if (selector.requiresIncorporatedPlace === true && geography.incorporatedPlaceName === undefined) {
    return false;
  }
  if (selector.requiresIncorporatedPlace === false && geography.incorporatedPlaceName !== undefined) {
    return false;
  }

  return true;
}

// Pure/read-only selector — persists nothing. Behavior:
//  - exactly one matching HUMAN_REVIEWED mapping -> RESOLVED trusted AHJ
//  - no HUMAN_REVIEWED match -> NONE (a PROVISIONAL-only match also lands
//    here: it must never drive a trusted resolution)
//  - more than one matching HUMAN_REVIEWED mapping -> AMBIGUOUS
export function resolveMappedJurisdiction(
  geography: ResolvedGeography,
  mappings: readonly AhjMapping[] = AHJ_MAPPINGS
): MappedJurisdictionResult {
  const trustedMatches = mappings.filter(
    (mapping) => mapping.reviewStatus === "HUMAN_REVIEWED" && matchesSelector(geography, mapping.selector)
  );

  if (trustedMatches.length === 1) {
    return { status: "RESOLVED", jurisdictionId: trustedMatches[0].jurisdictionId, mapping: trustedMatches[0] };
  }
  if (trustedMatches.length > 1) {
    return { status: "AMBIGUOUS", candidates: trustedMatches };
  }
  return { status: "NONE" };
}
