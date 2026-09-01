import { describe, expect, it } from "vitest";
import { RULE_PACKS, selectRulePack } from "../select-pack";
import { validateRulePackRegistry } from "../validate-pack";

describe("selectRulePack", () => {
  it("selects the California building-adu pack for California + building-adu", () => {
    const pack = selectRulePack("Sacramento, CA", "building-adu");
    expect(pack?.id).toBe("california-building-adu");
  });

  it("returns null for a non-California jurisdiction", () => {
    expect(selectRulePack("Austin, TX", "building-adu")).toBeNull();
  });

  it("returns null for an unsupported review profile in a California jurisdiction", () => {
    expect(selectRulePack("Sacramento, CA", "electrical")).toBeNull();
  });

  it("returns null for an ambiguous jurisdiction string", () => {
    expect(selectRulePack("California City, NV", "building-adu")).toBeNull();
  });

  it("is deterministic across repeated calls", () => {
    const a = selectRulePack("Sacramento, CA", "building-adu");
    const b = selectRulePack("Sacramento, CA", "building-adu");
    expect(a?.id).toBe(b?.id);
    expect(a?.version).toBe(b?.version);
  });
});

describe("RULE_PACKS registry", () => {
  it("has unique pack ids", () => {
    expect(validateRulePackRegistry(RULE_PACKS)).toEqual([]);
  });
});
