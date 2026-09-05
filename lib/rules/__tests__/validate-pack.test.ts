import { describe, expect, it } from "vitest";
import { validateRulePack, validateRulePackRegistry } from "../validate-pack";
import { CALIFORNIA_BUILDING_ADU_PACK } from "../california-building-adu";
import { FIXTURE_LOCAL_RULE_PACK, FIXTURE_RULE_PACK } from "./fixtures";
import type { RulePack } from "../types";

describe("validateRulePack — real pilot pack", () => {
  it("is valid with zero errors", () => {
    expect(validateRulePack(CALIFORNIA_BUILDING_ADU_PACK)).toEqual([]);
  });
});

describe("validateRulePack — synthetic fixture pack", () => {
  it("is valid (including the HUMAN_REVIEWED fixture rule) once its profile id is declared known", () => {
    const errors = validateRulePack(FIXTURE_RULE_PACK, { knownReviewProfileIds: ["test-fixture"] });
    expect(errors).toEqual([]);
  });

  it("flags an unknown review profile id when not declared", () => {
    const errors = validateRulePack(FIXTURE_RULE_PACK);
    expect(errors.some((e) => e.includes("not a known review profile id"))).toBe(true);
  });
});

describe("validateRulePack — failure detection", () => {
  const knownOptions = { knownReviewProfileIds: ["test-fixture"] };

  it("flags a duplicate rule id within a pack", () => {
    const broken: RulePack = {
      ...FIXTURE_RULE_PACK,
      rules: [FIXTURE_RULE_PACK.rules[0], FIXTURE_RULE_PACK.rules[0]],
    };
    const errors = validateRulePack(broken, knownOptions);
    expect(errors.some((e) => e.includes("duplicate rule id"))).toBe(true);
  });

  it("flags a rule id that doesn't follow the rule:<jurisdiction>:<profile>:<slug> convention", () => {
    const broken: RulePack = {
      ...FIXTURE_RULE_PACK,
      rules: [{ ...FIXTURE_RULE_PACK.rules[0], id: "not-a-valid-id" }],
    };
    const errors = validateRulePack(broken, knownOptions);
    expect(errors.some((e) => e.includes("does not follow"))).toBe(true);
  });

  it("flags an empty title", () => {
    const broken: RulePack = {
      ...FIXTURE_RULE_PACK,
      rules: [{ ...FIXTURE_RULE_PACK.rules[0], title: "" }],
    };
    const errors = validateRulePack(broken, knownOptions);
    expect(errors.some((e) => e.includes("title must be non-empty"))).toBe(true);
  });

  it("flags missing source metadata (sourceName)", () => {
    const broken: RulePack = {
      ...FIXTURE_RULE_PACK,
      rules: [{ ...FIXTURE_RULE_PACK.rules[0], sourceName: "" }],
    };
    const errors = validateRulePack(broken, knownOptions);
    expect(errors.some((e) => e.includes("sourceName must be non-empty"))).toBe(true);
  });

  it("flags a source URL not on the allowlist", () => {
    const broken: RulePack = {
      ...FIXTURE_RULE_PACK,
      rules: [{ ...FIXTURE_RULE_PACK.rules[0], sourceUrl: "https://example.com/not-official" }],
    };
    const errors = validateRulePack(broken, knownOptions);
    expect(errors.some((e) => e.includes("not an allowed HTTPS official-domain URL"))).toBe(true);
  });

  it("flags an unknown legalEffect value", () => {
    const broken = {
      ...FIXTURE_RULE_PACK,
      rules: [{ ...FIXTURE_RULE_PACK.rules[0], legalEffect: "NOT_A_REAL_EFFECT" }],
    } as unknown as RulePack;
    const errors = validateRulePack(broken, knownOptions);
    expect(errors.some((e) => e.includes("unknown legalEffect"))).toBe(true);
  });

  it("flags an unknown reviewStatus value", () => {
    const broken = {
      ...FIXTURE_RULE_PACK,
      rules: [{ ...FIXTURE_RULE_PACK.rules[0], reviewStatus: "NOT_A_REAL_STATUS" }],
    } as unknown as RulePack;
    const errors = validateRulePack(broken, knownOptions);
    expect(errors.some((e) => e.includes("unknown reviewStatus"))).toBe(true);
  });

  it("flags empty reviewerGuidance", () => {
    const broken: RulePack = {
      ...FIXTURE_RULE_PACK,
      rules: [{ ...FIXTURE_RULE_PACK.rules[0], reviewerGuidance: "" }],
    };
    const errors = validateRulePack(broken, knownOptions);
    expect(errors.some((e) => e.includes("reviewerGuidance must be non-empty"))).toBe(true);
  });
});

describe("validateRulePack — pack.displayName (multi-pack provenance milestone)", () => {
  it("flags an empty pack.displayName", () => {
    const broken: RulePack = { ...FIXTURE_RULE_PACK, displayName: "" };
    const errors = validateRulePack(broken, { knownReviewProfileIds: ["test-fixture"] });
    expect(errors.some((e) => e.includes("pack.displayName must be non-empty"))).toBe(true);
  });

  it("is valid with a non-empty pack.displayName", () => {
    expect(validateRulePack(CALIFORNIA_BUILDING_ADU_PACK)).toEqual([]);
    expect(CALIFORNIA_BUILDING_ADU_PACK.displayName).toBe("California Building ADU");
  });
});

describe("validateRulePack — pack-level layer/jurisdictionId/reviewStatus (Commit 2)", () => {
  const knownOptions = { knownReviewProfileIds: ["test-fixture", "building-adu"] };

  it("flags an unknown pack.layer value", () => {
    const broken = { ...FIXTURE_RULE_PACK, layer: "NATIONAL" } as unknown as RulePack;
    const errors = validateRulePack(broken, knownOptions);
    expect(errors.some((e) => e.includes('pack.layer "NATIONAL" is not a known layer'))).toBe(true);
  });

  it("flags an unknown pack.reviewStatus value", () => {
    const broken = { ...FIXTURE_RULE_PACK, reviewStatus: "NOT_A_REAL_STATUS" } as unknown as RulePack;
    const errors = validateRulePack(broken, knownOptions);
    expect(errors.some((e) => e.includes("pack.reviewStatus") && e.includes("is not a known review status"))).toBe(
      true
    );
  });

  it("flags a LOCAL pack missing jurisdictionId", () => {
    const broken: RulePack = { ...FIXTURE_LOCAL_RULE_PACK, jurisdictionId: undefined };
    const errors = validateRulePack(broken, knownOptions);
    expect(errors.some((e) => e.includes("pack.jurisdictionId is required for a LOCAL pack"))).toBe(true);
  });

  it("flags a LOCAL pack with an unknown jurisdictionId", () => {
    const broken = {
      ...FIXTURE_LOCAL_RULE_PACK,
      jurisdictionId: "not-a-real-jurisdiction-id",
    } as unknown as RulePack;
    const errors = validateRulePack(broken, knownOptions);
    expect(errors.some((e) => e.includes("is not a known JurisdictionId"))).toBe(true);
  });

  it("flags a STATE pack that declares a jurisdictionId", () => {
    const broken = { ...FIXTURE_RULE_PACK, jurisdictionId: "us-ca" } as unknown as RulePack;
    const errors = validateRulePack(broken, knownOptions);
    expect(errors.some((e) => e.includes("must not be set for a STATE pack"))).toBe(true);
  });

  it("is valid with zero errors for the real California STATE pack", () => {
    expect(validateRulePack(CALIFORNIA_BUILDING_ADU_PACK)).toEqual([]);
  });

  it("is valid with zero errors for the synthetic LOCAL fixture pack", () => {
    expect(validateRulePack(FIXTURE_LOCAL_RULE_PACK, knownOptions)).toEqual([]);
  });
});

describe("validateRulePackRegistry", () => {
  it("flags duplicate pack ids across a registry", () => {
    const errors = validateRulePackRegistry([CALIFORNIA_BUILDING_ADU_PACK, CALIFORNIA_BUILDING_ADU_PACK]);
    expect(errors.some((e) => e.includes("duplicate pack id"))).toBe(true);
  });

  it("passes for a registry with unique pack ids", () => {
    expect(validateRulePackRegistry([CALIFORNIA_BUILDING_ADU_PACK, FIXTURE_RULE_PACK])).toEqual([]);
  });

  it("flags a duplicate rule id across two DIFFERENT packs (cross-registry uniqueness, Commit 2)", () => {
    const collidingPack: RulePack = {
      ...FIXTURE_LOCAL_RULE_PACK,
      id: "another-pack-with-a-colliding-rule-id",
      rules: [CALIFORNIA_BUILDING_ADU_PACK.rules[0]],
    };
    const errors = validateRulePackRegistry([CALIFORNIA_BUILDING_ADU_PACK, collidingPack]);
    expect(
      errors.some((e) => e.includes(`duplicate rule id "${CALIFORNIA_BUILDING_ADU_PACK.rules[0].id}"`))
    ).toBe(true);
  });

  it("passes for a registry whose packs have no rule id overlap", () => {
    expect(validateRulePackRegistry([CALIFORNIA_BUILDING_ADU_PACK, FIXTURE_LOCAL_RULE_PACK])).toEqual([]);
  });
});
