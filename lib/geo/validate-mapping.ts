import type { AhjMapping } from "./types";
import { isJurisdictionId } from "../rules/types";
import type { RuleReviewStatus } from "../rules/types";
import { ALLOWED_AHJ_SOURCE_URL_DOMAINS, isAllowedAhjSourceUrl } from "./source-url";

const REVIEW_STATUSES: readonly RuleReviewStatus[] = ["PROVISIONAL", "HUMAN_REVIEWED"];

export type ValidateAhjMappingOptions = {
  allowedSourceUrlDomains?: readonly string[];
};

// Deterministic validation for one AHJ mapping record — mirrors
// lib/rules/validate-pack.ts's shape/intent for the analogous RulePack
// concept. Returns an empty array when valid. No network calls, no
// source-URL fetching.
export function validateAhjMapping(mapping: AhjMapping, options: ValidateAhjMappingOptions = {}): string[] {
  const allowedDomains = options.allowedSourceUrlDomains ?? ALLOWED_AHJ_SOURCE_URL_DOMAINS;
  const errors: string[] = [];
  const label = mapping.id.trim().length > 0 ? mapping.id : "(mapping with missing id)";

  if (mapping.id.trim().length === 0) errors.push("mapping.id must be non-empty");
  if (!isJurisdictionId(mapping.jurisdictionId)) {
    errors.push(`${label}: jurisdictionId "${mapping.jurisdictionId}" is not a known JurisdictionId`);
  }
  if (mapping.displayName.trim().length === 0) errors.push(`${label}: displayName must be non-empty`);
  if (mapping.sourceName.trim().length === 0) errors.push(`${label}: sourceName must be non-empty`);

  if (mapping.sourceUrl.trim().length === 0) {
    errors.push(`${label}: sourceUrl must be non-empty`);
  } else if (!isAllowedAhjSourceUrl(mapping.sourceUrl, allowedDomains)) {
    errors.push(`${label}: sourceUrl is not an allowed HTTPS official-domain URL`);
  }

  if (!REVIEW_STATUSES.includes(mapping.reviewStatus)) {
    errors.push(`${label}: unknown reviewStatus "${mapping.reviewStatus}"`);
  }

  if (mapping.selector.stateFips.trim().length === 0) {
    errors.push(`${label}: selector.stateFips must be non-empty`);
  }
  if (mapping.selector.countyFips.trim().length === 0) {
    errors.push(`${label}: selector.countyFips must be non-empty`);
  }

  return errors;
}

export function validateAhjMappingRegistry(mappings: readonly AhjMapping[]): string[] {
  const errors: string[] = [];
  const seenIds = new Set<string>();

  for (const mapping of mappings) {
    errors.push(...validateAhjMapping(mapping));
    if (seenIds.has(mapping.id)) errors.push(`duplicate mapping id "${mapping.id}"`);
    seenIds.add(mapping.id);
  }

  return errors;
}
