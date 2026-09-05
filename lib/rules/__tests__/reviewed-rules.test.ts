import { describe, expect, it } from "vitest";
import { CALIFORNIA_BUILDING_ADU_PACK } from "../california-building-adu";
import { composeReviewedRules, getReviewedRules, RulePackCompositionError } from "../reviewed-rules";
import type { AppliedRulePack } from "../types";
import {
  FIXTURE_HUMAN_REVIEWED_RULE,
  FIXTURE_LOCAL_RULE,
  FIXTURE_LOCAL_RULE_PACK,
  FIXTURE_RULE_PACK,
} from "./fixtures";

describe("getReviewedRules", () => {
  it("returns exactly the two approved pilot rules, in deterministic pack order", () => {
    const reviewed = getReviewedRules(CALIFORNIA_BUILDING_ADU_PACK);
    expect(reviewed.map((r) => r.id)).toEqual([
      "rule:california:building-adu:setback",
      "rule:california:building-adu:height",
    ]);
    expect(reviewed).toHaveLength(2);
    for (const rule of reviewed) {
      expect(rule.reviewStatus).toBe("HUMAN_REVIEWED");
    }
  });

  it("excludes PROVISIONAL rules and returns only HUMAN_REVIEWED rules from a mixed-status pack", () => {
    const reviewed = getReviewedRules(FIXTURE_RULE_PACK);
    expect(reviewed).toEqual([FIXTURE_HUMAN_REVIEWED_RULE]);
  });

  it("is not merely always empty — a HUMAN_REVIEWED fixture rule is selectable", () => {
    const reviewed = getReviewedRules(FIXTURE_RULE_PACK);
    expect(reviewed.some((r) => r.reviewStatus === "HUMAN_REVIEWED")).toBe(true);
    expect(reviewed.some((r) => r.reviewStatus === "PROVISIONAL")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// composeReviewedRules — Commit 2 (multi-pack composition).
// ---------------------------------------------------------------------------

const STATE_ENTRY: AppliedRulePack = {
  pack: CALIFORNIA_BUILDING_ADU_PACK,
  layer: "STATE",
  position: 0,
  jurisdictionId: null,
};

const LOCAL_ENTRY: AppliedRulePack = {
  pack: FIXTURE_LOCAL_RULE_PACK,
  layer: "LOCAL",
  position: 1,
  jurisdictionId: "us-ca-los-angeles-county",
};

describe("composeReviewedRules", () => {
  it("returns [] for an empty applied-pack set (no pack applies)", () => {
    expect(composeReviewedRules([])).toEqual([]);
  });

  it("returns exactly the STATE pack's own reviewed rules, in the pack's own order, for a STATE-only applied set", () => {
    const rules = composeReviewedRules([STATE_ENTRY]);
    expect(rules).toEqual(getReviewedRules(CALIFORNIA_BUILDING_ADU_PACK));
    expect(rules.map((r) => r.id)).toEqual([
      "rule:california:building-adu:setback",
      "rule:california:building-adu:height",
    ]);
  });

  it("concatenates STATE rules before LOCAL rules, preserving each pack's own order, with no merging", () => {
    const rules = composeReviewedRules([STATE_ENTRY, LOCAL_ENTRY]);
    expect(rules.map((r) => r.id)).toEqual([
      "rule:california:building-adu:setback",
      "rule:california:building-adu:height",
      FIXTURE_LOCAL_RULE.id,
    ]);
    // Every field preserved verbatim — no rewriting.
    expect(rules[2]).toEqual(FIXTURE_LOCAL_RULE);
  });

  it("is order-independent on the input array — always orders by position, not array order", () => {
    const rules = composeReviewedRules([LOCAL_ENTRY, STATE_ENTRY]);
    expect(rules.map((r) => r.id)).toEqual([
      "rule:california:building-adu:setback",
      "rule:california:building-adu:height",
      FIXTURE_LOCAL_RULE.id,
    ]);
  });

  it("throws RulePackCompositionError on a duplicate applied-pack id", () => {
    expect(() => composeReviewedRules([STATE_ENTRY, { ...STATE_ENTRY, position: 1 }])).toThrow(
      RulePackCompositionError
    );
  });

  it("throws RulePackCompositionError on a duplicate applied-pack position", () => {
    expect(() => composeReviewedRules([STATE_ENTRY, { ...LOCAL_ENTRY, position: 0 }])).toThrow(
      RulePackCompositionError
    );
  });

  it("throws RulePackCompositionError on a duplicate rule id across two different applied packs", () => {
    const collidingPack = { ...FIXTURE_LOCAL_RULE_PACK, id: "colliding-pack", rules: [CALIFORNIA_BUILDING_ADU_PACK.rules[0]] };
    const collidingEntry: AppliedRulePack = { pack: collidingPack, layer: "LOCAL", position: 1, jurisdictionId: "us-ca-los-angeles-county" };
    expect(() => composeReviewedRules([STATE_ENTRY, collidingEntry])).toThrow(RulePackCompositionError);
  });

  it("excludes a PROVISIONAL rule from a HUMAN_REVIEWED pack while composing (rule-level gate still applies)", () => {
    const mixedEntry: AppliedRulePack = { pack: FIXTURE_RULE_PACK, layer: "STATE", position: 0, jurisdictionId: null };
    const rules = composeReviewedRules([mixedEntry]);
    expect(rules).toEqual([FIXTURE_HUMAN_REVIEWED_RULE]);
  });
});
