// ---------------------------------------------------------------------------
// Checked-in, server-controlled Coastal Zone GIS source configuration
// (Commit 2 of the geographic-applicability-facts / Coastal Zone gating
// milestone). Mirrors lib/geo/mappings.ts's AhjMapping precedent: dataset/
// source identity and human-review status live here, in checked-in code —
// never in a DB column, and never client-controlled anywhere (see
// lib/rules/select-pack.ts's isTrustedPack()/lib/geo/resolve-mapped-
// jurisdiction.ts's identical HUMAN_REVIEWED gate for the analogous
// AhjMapping/RulePack concepts).
//
// LIVE GOVERNMENT GIS QUERY, not a checked-in boundary snapshot — see
// lib/geo/coastal-zone-provider.ts, which queries this config's `endpoint`
// directly at submission-enrichment time. This is a conservative screening
// fact intended to gate future LOCAL rule-pack eligibility (lib/rules/
// types.ts's ApplicabilityFactRequirement) — it is NOT a formal California
// Coastal Commission boundary determination, and point classification
// against this layer carries no survey-level precision claim.
//
// The fact this config feeds answers one specific legal question: is the
// project location inside the California Coastal Act Coastal Zone boundary
// relevant to Los Angeles County Code § 22.140.640(B)? It is deliberately
// NOT the Marina del Rey Local Coastal Program boundary, a postal locality,
// a municipal boundary, shoreline proximity, or a generic "coastal area."
//
// Only `reviewStatus: "HUMAN_REVIEWED"` may ever produce a trusted,
// persistable INSIDE/OUTSIDE fact (see resolve-submission-jurisdiction.ts's
// resolveCoastalZoneFact()) — a PROVISIONAL config's query is never even
// attempted. reviewStatus is checked-in server code, never a request/DB
// value, so it can never be client-controlled.
// ---------------------------------------------------------------------------

import type { RuleReviewStatus } from "../rules/types";
import type { ApplicabilityFactSource } from "./applicability-facts";

export type CoastalZoneSourceConfig = {
  id: string;
  authority: string;
  layerName: string;
  endpoint: string;
  source: ApplicabilityFactSource;
  reviewStatus: RuleReviewStatus;
};

// Human-reviewed 2026 confirmation: endpoint is the government-hosted
// Caltrans FeatureServer layer exposing the California Coastal Commission's
// Coastal Zone boundary polygon (layer 0 of the DEA_Coastal_Zone_Boundary
// service) — not a commercial provider, not a scraped map tile, not this
// codebase's own checked-in snapshot. Reviewed and approved for production
// use as part of this milestone's completed PM/research passes.
export const COASTAL_ZONE_SOURCE: CoastalZoneSourceConfig = {
  id: "coastal-zone:california-coastal-commission:caltrans-dea-coastal-zone-boundary",
  authority: "California Coastal Commission",
  layerName: "California Coastal Act Coastal Zone Boundary (Caltrans DEA_Coastal_Zone_Boundary, layer 0)",
  endpoint: "https://caltrans-gis.dot.ca.gov/arcgis/rest/services/CHhqenvi/DEA_Coastal_Zone_Boundary/FeatureServer/0",
  source: "government-gis",
  reviewStatus: "HUMAN_REVIEWED",
};
