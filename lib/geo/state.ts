import type { JurisdictionId } from "../rules/types";
import type { ResolvedGeography } from "./types";

// Deterministic state-identity resolution from structured provider
// geography — a checked-in registry, NOT a re-use of
// lib/rules/jurisdiction.ts's isCaliforniaJurisdiction() (which matches
// free-text jurisdiction strings for rule-pack applicability and is
// untouched by this milestone). Grows only as real states are onboarded.
//
// Matches on the geography's stateName (see the data-availability note on
// ResolvedGeography in types.ts — numeric state FIPS wasn't sourced for
// this milestone either, so name is today's practical key here too).
const STATE_JURISDICTION_BY_NAME: Readonly<Record<string, JurisdictionId>> = {
  California: "us-ca",
};

export function resolveStateJurisdiction(geography: ResolvedGeography): JurisdictionId | null {
  return STATE_JURISDICTION_BY_NAME[geography.stateName] ?? null;
}
