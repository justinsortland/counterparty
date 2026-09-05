import { CALIFORNIA_BUILDING_ADU_PACK } from "./california-building-adu";
import { LOS_ANGELES_COUNTY_BUILDING_ADU_PACK } from "./los-angeles-county-building-adu";
import { isCaliforniaJurisdiction } from "./jurisdiction";
import { isJurisdictionId } from "./types";
import type { ApplicabilityFactRequirement, AppliedRulePack, JurisdictionId, RulePack } from "./types";
// Type-only import — erased at compile time, no runtime dependency on
// Prisma/the DB (same convention as lib/ai/reviewer.ts's PermitType/
// ProjectType/etc. type-only imports from "@prisma/client"). Reused here
// only so SelectRulePacksContext's resolutionStatus field matches
// prisma/schema.prisma's ResolutionStatus enum exactly, without redeclaring
// it as a separate local union.
import type { ResolutionStatus } from "@prisma/client";

// The first production LOCAL pack (los-angeles-county-building-adu) joins
// the registry alongside the existing California STATE pack — selectLocalPack()
// below only ever returns it for a USER_CONFIRMED us-ca-los-angeles-county
// resolution with a satisfied coastal-zone: OUTSIDE applicabilityFacts
// requirement (see that pack's own file for the full applicability story).
export const RULE_PACKS: readonly RulePack[] = [
  CALIFORNIA_BUILDING_ADU_PACK,
  LOS_ANGELES_COUNTY_BUILDING_ADU_PACK,
];

// Deterministic (jurisdiction, reviewProfileId) -> pack lookup. Unsupported
// jurisdiction or profile resolves to null — never a guessed match.
//
// Commit 2 (multi-pack composition): this function is now a NARROW
// backward-compatibility wrapper, kept only because lib/ai/reviewer.ts's
// buildJurisdictionRuleItems() falls back to it when a caller's ReviewInput
// doesn't carry an already-composed jurisdictionRules list (e.g. the eval
// harness's synthetic ReviewInput fixtures), and because select-pack.test.ts
// keeps direct coverage of it. It returns the single STATE/primary pack
// only — it is NOT the multi-pack source of truth going forward; that is
// selectRulePacks() below, which delegates its own STATE branch to this
// exact function (never a reimplementation) so every existing
// selectRulePack() caller/behavior is preserved byte-for-byte.
export function selectRulePack(jurisdiction: string, reviewProfileId: string): RulePack | null {
  if (!isCaliforniaJurisdiction(jurisdiction)) return null;

  return (
    RULE_PACKS.find(
      (pack) => pack.jurisdiction === "CALIFORNIA" && pack.reviewProfileId === reviewProfileId
    ) ?? null
  );
}

// ---------------------------------------------------------------------------
// Multi-pack composition — Commit 2.
// ---------------------------------------------------------------------------

// Minimal, server-built context for selectRulePacks()'s LOCAL branch. Built
// by the caller (lib/jobs/process-review-job.ts) from a DB-read Submission's
// own already-trusted fields — resolvedJurisdictionId/resolutionStatus are
// only ever populated by the trusted resolver (lib/geo/), never client
// input (see prisma/schema.prisma's doc comments on those columns). The
// STATE branch below uses only `jurisdiction`/`reviewProfileId` (via the
// unchanged selectRulePack() above) — resolvedJurisdictionId/
// resolutionStatus play no role in STATE applicability and never will under
// this contract.
// Normalized fact map, not raw Prisma SubmissionApplicabilityFact rows —
// the caller (process-review-job.ts) loads/normalizes facts once (via
// lib/geo/applicability-facts.ts's getCoastalZoneStatus(), narrowed to
// exclude "UNKNOWN") in the same DB read that already fetches
// resolvedJurisdictionId/resolutionStatus below. selectRulePacks() itself
// never queries the database — this stays a plain in-memory context object.
// Absence of a key means UNKNOWN for that fact (fails closed — see
// applicabilityFactsSatisfied() below), exactly like the absence of a
// SubmissionApplicabilityFact row.
export type NormalizedApplicabilityFacts = {
  "coastal-zone"?: "INSIDE" | "OUTSIDE";
};

export type SelectRulePacksContext = {
  jurisdiction: string;
  reviewProfileId: string;
  resolvedJurisdictionId: string | null;
  resolutionStatus: ResolutionStatus;
  applicabilityFacts?: NormalizedApplicabilityFacts;
};

// Pack-level trust gate — see RulePack.reviewStatus's doc comment in
// types.ts. Applied uniformly to both STATE and LOCAL candidates below; a
// no-op for the real California STATE pack (already HUMAN_REVIEWED at both
// the pack and rule level) but a hard exclusion for any PROVISIONAL pack,
// including a PROVISIONAL test fixture.
function isTrustedPack(pack: RulePack): boolean {
  return pack.reviewStatus === "HUMAN_REVIEWED";
}

// Cumulative applicability-fact gate for a LOCAL pack's optional
// `applicabilityFacts` requirements (RulePack.applicabilityFacts — see
// types.ts). ALL requirements must be satisfied (ANDed); a pack with no
// requirements trivially passes (the current California STATE pack has none
// and never reaches this function at all — see selectRulePacks() below).
// Missing/UNKNOWN fails closed: an absent key on `facts` never satisfies a
// requirement, regardless of the requirement's `equals` value.
function applicabilityFactsSatisfied(
  requirements: readonly ApplicabilityFactRequirement[] | undefined,
  facts: NormalizedApplicabilityFacts | undefined
): boolean {
  if (!requirements || requirements.length === 0) return true;
  return requirements.every((requirement) => facts?.[requirement.key] === requirement.equals);
}

// LOCAL trust gate — ALL of the following, cumulative: USER_CONFIRMED
// resolution + a canonical resolved local jurisdiction id + a HUMAN_REVIEWED
// LOCAL pack in `registry` that declares applicability to that exact
// jurisdictionId and the given reviewProfileId + (Commit 2) every one of
// that pack's own optional applicabilityFacts requirements, if any, actually
// satisfied by context.applicabilityFacts (see applicabilityFactsSatisfied()
// above). Deliberately never consults Submission.address, Submission.
// jurisdiction (free text), Census place/county names, or a
// RESOLVED-but-not-confirmed candidate — only the trusted
// resolvedJurisdictionId/resolutionStatus pair plus the normalized fact map.
//
// `registry` defaults to the real RULE_PACKS in selectRulePacks() below,
// which currently contains zero LOCAL packs — so production LOCAL selection
// always returns null today. Tests inject a synthetic fixture-only registry
// (lib/rules/__tests__/fixtures.ts) to prove this function without ever
// making that fixture reachable from production selection.
function selectLocalPack(
  context: SelectRulePacksContext,
  registry: readonly RulePack[]
): { pack: RulePack; jurisdictionId: JurisdictionId } | null {
  if (context.resolutionStatus !== "USER_CONFIRMED") return null;
  if (!context.resolvedJurisdictionId || !isJurisdictionId(context.resolvedJurisdictionId)) return null;

  const jurisdictionId = context.resolvedJurisdictionId;
  const candidate = registry.find(
    (pack) =>
      pack.layer === "LOCAL" &&
      pack.jurisdictionId === jurisdictionId &&
      pack.reviewProfileId === context.reviewProfileId
  );

  if (!candidate || !isTrustedPack(candidate)) return null;
  if (!applicabilityFactsSatisfied(candidate.applicabilityFacts, context.applicabilityFacts)) return null;
  return { pack: candidate, jurisdictionId };
}

// Runtime source-of-truth selector — returns the deterministic ordered set
// of packs actually applicable to `context`: zero-or-one STATE pack at
// position 0, zero-or-one LOCAL pack at position 1. `position` controls
// deterministic processing/presentation order only — never legal supremacy
// (see AppliedRulePack's doc comment in types.ts). Only STATE/LOCAL are
// supported in this slice — no federal/district/parcel layers.
//
// STATE branch: delegates to the unchanged selectRulePack() above — the
// EXACT SAME free-text isCaliforniaJurisdiction() applicability logic
// selectRulePack() has always used, so every input where selectRulePack()
// already returned the California pack keeps doing so here, and every input
// where it returned null keeps doing so here (see select-pack.test.ts's
// equivalence tests). jurisdictionId is always null for the STATE entry —
// that path never consults the trusted resolver (see ReviewRulePack.
// jurisdictionId's doc comment in prisma/schema.prisma).
//
// LOCAL branch: see selectLocalPack() above. `localRegistry` is a separate,
// LOCAL-only override so tests can inject a synthetic fixture pack without
// ever making it reachable from the real RULE_PACKS constant used elsewhere
// in this file/production; production callers never pass a second argument.
export function selectRulePacks(
  context: SelectRulePacksContext,
  localRegistry: readonly RulePack[] = RULE_PACKS
): AppliedRulePack[] {
  const applied: AppliedRulePack[] = [];

  const statePack = selectRulePack(context.jurisdiction, context.reviewProfileId);
  if (statePack && isTrustedPack(statePack)) {
    applied.push({ pack: statePack, layer: "STATE", position: 0, jurisdictionId: null });
  }

  const local = selectLocalPack(context, localRegistry);
  if (local) {
    applied.push({
      pack: local.pack,
      layer: "LOCAL",
      position: applied.length,
      jurisdictionId: local.jurisdictionId,
    });
  }

  return applied;
}
