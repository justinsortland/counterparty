import { describe, expect, it } from "vitest";
import { CALIFORNIA_BUILDING_ADU_PACK, RULE_PACK_VERSION } from "../california-building-adu";
import { validateRulePack } from "../validate-pack";
import { isAllowedSourceUrl } from "../source-url";

describe("CALIFORNIA_BUILDING_ADU_PACK", () => {
  it("loads with the expected pack identity", () => {
    expect(CALIFORNIA_BUILDING_ADU_PACK.id).toBe("california-building-adu");
    expect(CALIFORNIA_BUILDING_ADU_PACK.version).toBe("v1");
    expect(RULE_PACK_VERSION).toBe("v1");
    expect(CALIFORNIA_BUILDING_ADU_PACK.jurisdiction).toBe("CALIFORNIA");
    expect(CALIFORNIA_BUILDING_ADU_PACK.reviewProfileId).toBe("building-adu");
  });

  it("contains exactly the two pilot rules with the exact stable ids", () => {
    const ids = CALIFORNIA_BUILDING_ADU_PACK.rules.map((r) => r.id);
    expect(ids).toEqual([
      "rule:california:building-adu:setback",
      "rule:california:building-adu:height",
    ]);
  });

  it("has unique rule ids", () => {
    const ids = CALIFORNIA_BUILDING_ADU_PACK.rules.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("marks both pilot rules HUMAN_REVIEWED (approved after source review)", () => {
    for (const rule of CALIFORNIA_BUILDING_ADU_PACK.rules) {
      expect(rule.reviewStatus).toBe("HUMAN_REVIEWED");
    }
  });

  it("assigns the documented legalEffect per rule", () => {
    const setback = CALIFORNIA_BUILDING_ADU_PACK.rules.find((r) => r.id.endsWith(":setback"));
    const height = CALIFORNIA_BUILDING_ADU_PACK.rules.find((r) => r.id.endsWith(":height"));
    expect(setback?.legalEffect).toBe("AGENCY_LIMIT");
    expect(height?.legalEffect).toBe("APPLICANT_ENTITLEMENT");
  });

  it("gives every rule a source URL that passes the official-domain allowlist", () => {
    for (const rule of CALIFORNIA_BUILDING_ADU_PACK.rules) {
      expect(isAllowedSourceUrl(rule.sourceUrl)).toBe(true);
    }
  });

  it("gives every rule non-empty required metadata", () => {
    for (const rule of CALIFORNIA_BUILDING_ADU_PACK.rules) {
      expect(rule.title.length).toBeGreaterThan(0);
      expect(rule.sourceSection.length).toBeGreaterThan(0);
      expect(rule.sourceName.length).toBeGreaterThan(0);
      expect(rule.reviewerGuidance.length).toBeGreaterThan(0);
    }
  });

  it("passes full pack validation with zero errors", () => {
    expect(validateRulePack(CALIFORNIA_BUILDING_ADU_PACK)).toEqual([]);
  });
});
