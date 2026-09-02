import { describe, expect, it } from "vitest";
import { CALIFORNIA_BUILDING_ADU_PACK } from "../california-building-adu";
import { getReviewedRules } from "../reviewed-rules";
import { FIXTURE_HUMAN_REVIEWED_RULE, FIXTURE_RULE_PACK } from "./fixtures";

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
