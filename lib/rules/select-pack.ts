import { CALIFORNIA_BUILDING_ADU_PACK } from "./california-building-adu";
import { isCaliforniaJurisdiction } from "./jurisdiction";
import type { RulePack } from "./types";

export const RULE_PACKS: readonly RulePack[] = [CALIFORNIA_BUILDING_ADU_PACK];

// Deterministic (jurisdiction, reviewProfileId) -> pack lookup. Unsupported
// jurisdiction or profile resolves to null — never a guessed match. Not
// wired into ReviewInput/the reviewer prompt in this commit.
export function selectRulePack(jurisdiction: string, reviewProfileId: string): RulePack | null {
  if (!isCaliforniaJurisdiction(jurisdiction)) return null;

  return (
    RULE_PACKS.find(
      (pack) => pack.jurisdiction === "CALIFORNIA" && pack.reviewProfileId === reviewProfileId
    ) ?? null
  );
}
