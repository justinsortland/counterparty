import type { JurisdictionId } from "../rules/types";
import type { ResolvedGeography } from "./types";

// Deterministic state-identity resolution from structured provider
// geography — a checked-in registry, NOT a re-use of
// lib/rules/jurisdiction.ts's isCaliforniaJurisdiction() (which matches
// free-text jurisdiction strings for rule-pack applicability and is
// untouched by this milestone). Grows only as real states are onboarded.
//
// Matches on the geography's stateFips (see the FIPS-convention note on
// ResolvedGeography in types.ts — a 2-digit state FIPS component, e.g.
// California = "06"), never on stateName, consistent with the AHJ mapping
// selector in mappings.ts/resolve-mapped-jurisdiction.ts: names are for
// diagnostics/display only and never drive trusted matching.
const STATE_JURISDICTION_BY_FIPS: Readonly<Record<string, JurisdictionId>> = {
  "06": "us-ca",
};

export function resolveStateJurisdiction(geography: ResolvedGeography): JurisdictionId | null {
  return STATE_JURISDICTION_BY_FIPS[geography.stateFips] ?? null;
}
