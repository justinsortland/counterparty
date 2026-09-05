import type { JurisdictionCode, LegalEffect, RulePack, RulePackLayer, RuleReviewStatus } from "./types";
import { isJurisdictionId } from "./types";
import { ALLOWED_SOURCE_URL_DOMAINS, isAllowedSourceUrl } from "./source-url";

const LEGAL_EFFECTS: readonly LegalEffect[] = [
  "PROJECT_REQUIREMENT",
  "AGENCY_LIMIT",
  "APPLICANT_ENTITLEMENT",
  "PROCEDURAL_PROTECTION",
];

const REVIEW_STATUSES: readonly RuleReviewStatus[] = ["PROVISIONAL", "HUMAN_REVIEWED"];

const KNOWN_JURISDICTIONS: readonly JurisdictionCode[] = ["CALIFORNIA"];

const KNOWN_LAYERS: readonly RulePackLayer[] = ["STATE", "LOCAL"];

export type ValidateRulePackOptions = {
  allowedSourceUrlDomains?: readonly string[];
  // Not sourced from lib/ai/review-profiles.ts (which doesn't export a raw
  // id list) — keep this list in sync by hand with the real ReviewProfile
  // ids used by any pack under test.
  knownReviewProfileIds?: readonly string[];
};

const DEFAULT_KNOWN_REVIEW_PROFILE_IDS: readonly string[] = ["building-adu"];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Returns an empty array when valid. No network calls.
export function validateRulePack(pack: RulePack, options: ValidateRulePackOptions = {}): string[] {
  const allowedDomains = options.allowedSourceUrlDomains ?? ALLOWED_SOURCE_URL_DOMAINS;
  const knownProfileIds = options.knownReviewProfileIds ?? DEFAULT_KNOWN_REVIEW_PROFILE_IDS;
  const errors: string[] = [];

  if (pack.id.trim().length === 0) errors.push("pack.id must be non-empty");
  if (pack.version.trim().length === 0) errors.push("pack.version must be non-empty");
  if (pack.displayName.trim().length === 0) errors.push("pack.displayName must be non-empty");
  if (!KNOWN_JURISDICTIONS.includes(pack.jurisdiction)) {
    errors.push(`pack.jurisdiction "${pack.jurisdiction}" is not a known jurisdiction`);
  }
  if (!knownProfileIds.includes(pack.reviewProfileId)) {
    errors.push(`pack.reviewProfileId "${pack.reviewProfileId}" is not a known review profile id`);
  }
  if (!KNOWN_LAYERS.includes(pack.layer)) {
    errors.push(`pack.layer "${pack.layer}" is not a known layer`);
  }
  if (!REVIEW_STATUSES.includes(pack.reviewStatus)) {
    errors.push(`pack.reviewStatus "${pack.reviewStatus}" is not a known review status`);
  }
  if (pack.layer === "LOCAL") {
    if (!pack.jurisdictionId) {
      errors.push("pack.jurisdictionId is required for a LOCAL pack");
    } else if (!isJurisdictionId(pack.jurisdictionId)) {
      errors.push(`pack.jurisdictionId "${pack.jurisdictionId}" is not a known JurisdictionId`);
    }
  } else if (pack.layer === "STATE" && pack.jurisdictionId) {
    errors.push(`pack.jurisdictionId must not be set for a STATE pack (got "${pack.jurisdictionId}")`);
  }

  const idPattern = new RegExp(
    `^rule:${pack.jurisdiction.toLowerCase()}:${escapeRegExp(pack.reviewProfileId)}:[a-z0-9-]+$`
  );
  const seenIds = new Set<string>();

  for (const rule of pack.rules) {
    const label = rule.id.trim().length > 0 ? rule.id : "(rule with missing id)";

    if (rule.id.trim().length === 0) {
      errors.push(`${label}: id must be non-empty`);
    } else {
      if (seenIds.has(rule.id)) errors.push(`${label}: duplicate rule id within pack`);
      seenIds.add(rule.id);
      if (!idPattern.test(rule.id)) {
        errors.push(`${label}: id does not follow the rule:<jurisdiction>:<profile>:<slug> convention`);
      }
    }

    if (rule.jurisdiction !== pack.jurisdiction) {
      errors.push(`${label}: rule.jurisdiction does not match pack.jurisdiction`);
    }
    if (rule.reviewProfileId !== pack.reviewProfileId) {
      errors.push(`${label}: rule.reviewProfileId does not match pack.reviewProfileId`);
    }
    if (rule.packVersion !== pack.version) {
      errors.push(`${label}: rule.packVersion does not match pack.version`);
    }
    if (rule.title.trim().length === 0) errors.push(`${label}: title must be non-empty`);
    if (rule.sourceSection.trim().length === 0) errors.push(`${label}: sourceSection must be non-empty`);
    if (rule.sourceName.trim().length === 0) errors.push(`${label}: sourceName must be non-empty`);
    if (rule.sourceUrl.trim().length === 0) {
      errors.push(`${label}: sourceUrl must be non-empty`);
    } else if (!isAllowedSourceUrl(rule.sourceUrl, allowedDomains)) {
      errors.push(`${label}: sourceUrl is not an allowed HTTPS official-domain URL`);
    }
    if (rule.ruleStatement.trim().length === 0) errors.push(`${label}: ruleStatement must be non-empty`);
    if (rule.reviewerGuidance.trim().length === 0) errors.push(`${label}: reviewerGuidance must be non-empty`);
    if (!LEGAL_EFFECTS.includes(rule.legalEffect)) {
      errors.push(`${label}: unknown legalEffect "${rule.legalEffect}"`);
    }
    if (!REVIEW_STATUSES.includes(rule.reviewStatus)) {
      errors.push(`${label}: unknown reviewStatus "${rule.reviewStatus}"`);
    }
  }

  return errors;
}

// Checks identity safety ACROSS the whole registry — not merely within one
// pack (validateRulePack() above already checks duplicate rule ids within a
// single pack). A rule id must be globally unique across every registered
// pack: two different packs declaring the same rule id is a hard failure,
// since a future multi-pack composition (lib/rules/reviewed-rules.ts's
// composeReviewedRules()) concatenates every applied pack's rules without
// namespacing or merging — a cross-pack collision there would be silently
// ambiguous evidence otherwise.
export function validateRulePackRegistry(packs: readonly RulePack[]): string[] {
  const errors: string[] = [];
  const seenIds = new Set<string>();
  const seenRuleIds = new Set<string>();
  for (const pack of packs) {
    if (seenIds.has(pack.id)) errors.push(`duplicate pack id "${pack.id}"`);
    seenIds.add(pack.id);

    for (const rule of pack.rules) {
      if (seenRuleIds.has(rule.id)) {
        errors.push(`duplicate rule id "${rule.id}" across rule packs in registry`);
      }
      seenRuleIds.add(rule.id);
    }
  }
  return errors;
}
