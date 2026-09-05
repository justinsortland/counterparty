// ---------------------------------------------------------------------------
// Submission geographic applicability facts (Prisma's
// SubmissionApplicabilityFact — see prisma/schema.prisma's doc comment on
// that model). Operational, mutable, per-Submission facts intended to be
// consulted at rule-pack selection time (a later commit); never snapshotted
// onto a Review/ReviewRulePack.
//
// Registry pattern mirrors lib/rules/types.ts's JURISDICTION_IDS/
// isJurisdictionId() and lib/geo/resolution.ts's RESOLUTION_SOURCES/
// isResolutionSource(): closed application-level string unions guarded by
// type predicates, NOT Prisma enums, so the fact registry can grow without a
// schema migration.
//
// UNKNOWN is represented by the ABSENCE of a fact row, never a persisted
// value — only "INSIDE"/"OUTSIDE" are ever valid stored values for the
// "coastal-zone" key. See getCoastalZoneStatus() below. No resolver exists
// yet in this commit; nothing writes a row.
// ---------------------------------------------------------------------------

// Grows only as real applicability facts are added (this commit adds only
// "coastal-zone", needed because a future LA County local rule candidate is
// carved out of Coastal Zone parcels).
export const APPLICABILITY_FACT_KEYS = ["coastal-zone"] as const;

export type ApplicabilityFactKey = (typeof APPLICABILITY_FACT_KEYS)[number];

export function isApplicabilityFactKey(value: string): value is ApplicabilityFactKey {
  return (APPLICABILITY_FACT_KEYS as readonly string[]).includes(value);
}

// Trusted persisted values for the "coastal-zone" fact key specifically.
// Deliberately excludes "UNKNOWN" — UNKNOWN is only ever the absence of a
// row (see getCoastalZoneStatus()), never a value written to factValue.
export const COASTAL_ZONE_FACT_VALUES = ["INSIDE", "OUTSIDE"] as const;

export type CoastalZoneFactValue = (typeof COASTAL_ZONE_FACT_VALUES)[number];

export function isCoastalZoneFactValue(value: string): value is CoastalZoneFactValue {
  return (COASTAL_ZONE_FACT_VALUES as readonly string[]).includes(value);
}

// Per-key value validation, NOT a flat global value union — future fact keys
// will have different value sets. Only one key exists today, so this is a
// small explicit dispatch rather than a generic schema engine; it grows one
// branch per future fact key.
export function isApplicabilityFactValue(factKey: ApplicabilityFactKey, value: string): boolean {
  if (factKey === "coastal-zone") return isCoastalZoneFactValue(value);
  return false;
}

// Mirrors lib/geo/resolution.ts's RESOLUTION_SOURCES casing convention
// (lowercase, hyphenated). Only the source a future resolver in this
// milestone would actually use — no manual-override/user-confirmed source
// exists yet, since there is no confirmation flow for applicability facts.
export const APPLICABILITY_FACT_SOURCES = ["government-gis"] as const;

export type ApplicabilityFactSource = (typeof APPLICABILITY_FACT_SOURCES)[number];

export function isApplicabilityFactSource(value: string): value is ApplicabilityFactSource {
  return (APPLICABILITY_FACT_SOURCES as readonly string[]).includes(value);
}

// A single applicability fact row as read back from the DB — the shape
// getCoastalZoneStatus() below consumes. Plain strings (not the closed
// unions) because this represents untrusted-until-validated DB content;
// isValidApplicabilityFact() below is the trust boundary.
export type ApplicabilityFact = {
  factKey: string;
  factValue: string;
  source: string;
};

export function isValidApplicabilityFact(fact: ApplicabilityFact): boolean {
  return (
    isApplicabilityFactKey(fact.factKey) &&
    isApplicabilityFactValue(fact.factKey, fact.factValue) &&
    isApplicabilityFactSource(fact.source)
  );
}

export type CoastalZoneStatus = CoastalZoneFactValue | "UNKNOWN";

// Effective coastal-zone status derived from whatever fact rows are actually
// persisted for a Submission. No "coastal-zone" row -> UNKNOWN (absence,
// never a stored value — see this file's header comment). A malformed/
// untrusted row (should never occur from a trusted write path, but this
// function must fail closed rather than blindly trust arbitrary DB content)
// also resolves to UNKNOWN instead of being cast.
export function getCoastalZoneStatus(facts: ApplicabilityFact[]): CoastalZoneStatus {
  const row = facts.find((fact) => fact.factKey === "coastal-zone");
  if (!row) return "UNKNOWN";
  if (!isValidApplicabilityFact(row)) return "UNKNOWN";
  return row.factValue as CoastalZoneFactValue;
}
