import { describe, expect, it } from "vitest";
import { CALIFORNIA_BUILDING_ADU_PACK } from "../california-building-adu";
import { getReviewedRules } from "../reviewed-rules";
import { FIXTURE_HUMAN_REVIEWED_RULE, FIXTURE_RULE_PACK } from "./fixtures";

describe("getReviewedRules", () => {
  it("returns zero rules for the real, unmodified pilot pack (both rules PROVISIONAL)", () => {
    expect(getReviewedRules(CALIFORNIA_BUILDING_ADU_PACK)).toEqual([]);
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
