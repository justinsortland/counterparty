import { describe, expect, it } from "vitest";
import {
  LA_COUNTY_BUILDING_ADU_RULE_PACK_VERSION,
  LOS_ANGELES_COUNTY_BUILDING_ADU_PACK,
} from "../los-angeles-county-building-adu";
import { validateRulePack } from "../validate-pack";
import { isAllowedSourceUrl } from "../source-url";

const RENTAL_DURATION_RULE_ID = "rule:california:building-adu:los-angeles-county-rental-duration";

describe("LOS_ANGELES_COUNTY_BUILDING_ADU_PACK — pack identity", () => {
  it("has the exact approved pack identity", () => {
    expect(LOS_ANGELES_COUNTY_BUILDING_ADU_PACK.id).toBe("los-angeles-county-building-adu");
    expect(LOS_ANGELES_COUNTY_BUILDING_ADU_PACK.version).toBe("v1");
    expect(LA_COUNTY_BUILDING_ADU_RULE_PACK_VERSION).toBe("v1");
    expect(LOS_ANGELES_COUNTY_BUILDING_ADU_PACK.displayName).toBe("Los Angeles County Building ADU");
    expect(LOS_ANGELES_COUNTY_BUILDING_ADU_PACK.layer).toBe("LOCAL");
    expect(LOS_ANGELES_COUNTY_BUILDING_ADU_PACK.jurisdiction).toBe("CALIFORNIA");
    expect(LOS_ANGELES_COUNTY_BUILDING_ADU_PACK.jurisdictionId).toBe("us-ca-los-angeles-county");
    expect(LOS_ANGELES_COUNTY_BUILDING_ADU_PACK.reviewProfileId).toBe("building-adu");
    expect(LOS_ANGELES_COUNTY_BUILDING_ADU_PACK.reviewStatus).toBe("HUMAN_REVIEWED");
  });

  it("structurally requires coastal-zone: OUTSIDE — not merely a prose caveat", () => {
    expect(LOS_ANGELES_COUNTY_BUILDING_ADU_PACK.applicabilityFacts).toEqual([
      { key: "coastal-zone", equals: "OUTSIDE" },
    ]);
  });

  it("contains exactly the one rental-duration rule with the exact stable id", () => {
    const ids = LOS_ANGELES_COUNTY_BUILDING_ADU_PACK.rules.map((r) => r.id);
    expect(ids).toEqual([RENTAL_DURATION_RULE_ID]);
  });

  it("passes full pack validation with zero errors", () => {
    expect(validateRulePack(LOS_ANGELES_COUNTY_BUILDING_ADU_PACK)).toEqual([]);
  });

  it("gives the rule a source URL that passes the official-domain allowlist", () => {
    const rule = LOS_ANGELES_COUNTY_BUILDING_ADU_PACK.rules[0];
    expect(isAllowedSourceUrl(rule.sourceUrl)).toBe(true);
  });
});

describe("LOS_ANGELES_COUNTY_BUILDING_ADU_PACK — rental-duration rule semantics", () => {
  const rule = LOS_ANGELES_COUNTY_BUILDING_ADU_PACK.rules[0];

  it("is HUMAN_REVIEWED", () => {
    expect(rule.reviewStatus).toBe("HUMAN_REVIEWED");
  });

  it("has legalEffect PROJECT_REQUIREMENT (a restriction on the project's own use, not an agency limit)", () => {
    expect(rule.legalEffect).toBe("PROJECT_REQUIREMENT");
  });

  it("has the exact source metadata", () => {
    expect(rule.sourceName).toBe("Los Angeles County Code");
    expect(rule.sourceSection).toBe("LA County Code § 22.140.640(F)(2) — Duration of Tenancy");
    expect(rule.sourceUrl).toBe(
      "https://library.municode.com/ca/los_angeles_county/codes/code_of_ordinances?nodeId=TIT22PLZO_DIV7STSPUS_CH22.140STSPUS_22.140.134CA"
    );
  });

  it("has the exact title", () => {
    expect(rule.title).toBe("Los Angeles County ADU/JADU rental duration");
  });

  it("states the current 'more than 30 consecutive days' threshold, never the superseded 'at least 30' wording", () => {
    expect(rule.ruleStatement).toMatch(/more than 30 consecutive days/);
    expect(rule.ruleStatement).not.toMatch(/at least 30/i);
    expect(rule.ruleStatement).not.toMatch(/30 (days )?or more/i);
    expect(rule.ruleStatement).not.toMatch(/>=\s*30/);
    expect(rule.ruleStatement).not.toMatch(/minimum (of )?30/i);
  });

  it("regression guard: no rule field anywhere uses the superseded 'at least 30' / '30 or more' wording", () => {
    const allText = [
      rule.ruleStatement,
      rule.applicability,
      rule.caveats,
      rule.reviewerGuidance,
      rule.sourceContext,
    ].join(" ");
    // "at least 30" appears exactly once, inside the explicit historical-wording
    // callout in sourceContext, and must never appear as if it were the current rule.
    expect(allText).not.toMatch(/(rule|must|required?)\s+(is\s+)?(at least 30|30 or more)/i);
  });

  it("states the exact-30-day vs 31+-day boundary explicitly", () => {
    expect(rule.ruleStatement).toMatch(/exactly 30 consecutive days does not satisfy/);
    expect(rule.ruleStatement).toMatch(/31 or more consecutive days does/);
  });

  it("applies only when the ADU/JADU is used as a rental — does not require or prohibit renting", () => {
    expect(rule.applicability).toMatch(/only when the ADU\/JADU is actually used, or proposed to be used, as a rental/);
    expect(rule.applicability).toMatch(/does not require an ADU\/JADU to be rented/);
    expect(rule.applicability).toMatch(/does not prohibit renting/);
  });

  it("states that absence of rental-duration information is not itself evidence of a violation", () => {
    expect(rule.applicability).toMatch(/absence of one is not itself evidence of a violation/);
    expect(rule.caveats).toMatch(/Do not infer noncompliance merely because rental duration is unaddressed/);
  });

  it("reviewerGuidance requires affirmative conflicting evidence before raising a finding", () => {
    expect(rule.reviewerGuidance).toMatch(/only when the submission's own facts affirmatively indicate/);
    expect(rule.reviewerGuidance).toMatch(/Do not infer a violation merely because rental duration is omitted/);
  });

  it("reviewerGuidance never turns this into a blanket short-term-rental ban or a design requirement", () => {
    expect(rule.reviewerGuidance).not.toMatch(/short-term rentals are illegal/i);
    expect(rule.reviewerGuidance).not.toMatch(/cannot be rented/i);
    expect(rule.reviewerGuidance).toMatch(/never treat this as a design requirement or an agency deadline/);
  });

  it("reviewerGuidance directs RESOLVE_WITH_AHJ for genuine legal/use ambiguity and defers Coastal Zone applicability to the pack-level gate", () => {
    expect(rule.reviewerGuidance).toMatch(/RESOLVE_WITH_AHJ when legal\/use applicability is genuinely uncertain/);
    expect(rule.reviewerGuidance).toMatch(/Do not re-litigate Coastal Zone applicability here/);
  });

  it("does not pin a required remediation actionType on the rule itself (JurisdictionRule has no such field)", () => {
    expect((rule as Record<string, unknown>).actionType).toBeUndefined();
    expect((rule as Record<string, unknown>).remediationActionType).toBeUndefined();
  });
});
