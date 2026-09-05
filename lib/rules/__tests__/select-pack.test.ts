import { describe, expect, it } from "vitest";
import { RULE_PACKS, selectRulePack, selectRulePacks } from "../select-pack";
import type { SelectRulePacksContext } from "../select-pack";
import { validateRulePackRegistry } from "../validate-pack";
import { FIXTURE_LOCAL_RULE_PACK, FIXTURE_PROVISIONAL_LOCAL_RULE_PACK } from "./fixtures";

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

  it("contains no production LOCAL pack (LOCAL selection is proven with test-only fixtures only)", () => {
    expect(RULE_PACKS.every((pack) => pack.layer === "STATE")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// selectRulePacks — Commit 2 (multi-pack composition).
// ---------------------------------------------------------------------------

function contextFor(overrides: Partial<SelectRulePacksContext> = {}): SelectRulePacksContext {
  return {
    jurisdiction: "Sacramento, CA",
    reviewProfileId: "building-adu",
    resolvedJurisdictionId: null,
    resolutionStatus: "UNRESOLVED",
    ...overrides,
  };
}

describe("selectRulePacks — STATE branch equivalence with selectRulePack (no regression)", () => {
  const CASES: Array<{ label: string; jurisdiction: string; reviewProfileId: string }> = [
    { label: "California + building-adu (comma-CA suffix)", jurisdiction: "Sacramento, CA", reviewProfileId: "building-adu" },
    { label: "California + building-adu (comma-California suffix)", jurisdiction: "Sacramento, California", reviewProfileId: "building-adu" },
    { label: "non-California jurisdiction", jurisdiction: "Austin, TX", reviewProfileId: "building-adu" },
    { label: "unsupported review profile in a California jurisdiction", jurisdiction: "Sacramento, CA", reviewProfileId: "electrical" },
    { label: "ambiguous jurisdiction string merely containing 'California'", jurisdiction: "California City, NV", reviewProfileId: "building-adu" },
    { label: "empty jurisdiction string", jurisdiction: "", reviewProfileId: "building-adu" },
    { label: "empty review profile id", jurisdiction: "Sacramento, CA", reviewProfileId: "" },
  ];

  for (const { label, jurisdiction, reviewProfileId } of CASES) {
    it(`matches selectRulePack() exactly for: ${label}`, () => {
      const legacy = selectRulePack(jurisdiction, reviewProfileId);
      const applied = selectRulePacks(contextFor({ jurisdiction, reviewProfileId }));
      const stateEntry = applied.find((a) => a.layer === "STATE");

      if (legacy === null) {
        expect(stateEntry).toBeUndefined();
      } else {
        expect(stateEntry).toBeDefined();
        expect(stateEntry?.pack.id).toBe(legacy.id);
        expect(stateEntry?.pack.version).toBe(legacy.version);
        expect(stateEntry?.pack.rules).toEqual(legacy.rules);
        expect(stateEntry?.position).toBe(0);
        expect(stateEntry?.jurisdictionId).toBeNull();
      }
    });
  }

  it("never adds a LOCAL entry for these STATE-only cases when no LOCAL context is supplied (resolutionStatus stays UNRESOLVED)", () => {
    for (const { jurisdiction, reviewProfileId } of CASES) {
      const applied = selectRulePacks(contextFor({ jurisdiction, reviewProfileId }));
      expect(applied.some((a) => a.layer === "LOCAL")).toBe(false);
    }
  });
});

describe("selectRulePacks — production LOCAL branch (no LOCAL pack registered)", () => {
  it("never selects a LOCAL pack against the real production registry, even with USER_CONFIRMED + a matching canonical id", () => {
    const applied = selectRulePacks(
      contextFor({
        resolvedJurisdictionId: "us-ca-los-angeles-county",
        resolutionStatus: "USER_CONFIRMED",
      })
    );
    expect(applied.some((a) => a.layer === "LOCAL")).toBe(false);
  });
});

describe("selectRulePacks — LOCAL branch with an injected test-only fixture registry (never production-reachable)", () => {
  const LOCAL_REGISTRY = [FIXTURE_LOCAL_RULE_PACK];

  it("selects the fixture LOCAL pack at position 1 when USER_CONFIRMED + a matching canonical local id", () => {
    const applied = selectRulePacks(
      contextFor({ resolvedJurisdictionId: "us-ca-los-angeles-county", resolutionStatus: "USER_CONFIRMED" }),
      LOCAL_REGISTRY
    );
    const local = applied.find((a) => a.layer === "LOCAL");
    expect(local).toBeDefined();
    expect(local?.pack.id).toBe(FIXTURE_LOCAL_RULE_PACK.id);
    expect(local?.position).toBe(1);
    expect(local?.jurisdictionId).toBe("us-ca-los-angeles-county");
  });

  it("does not select the fixture pack when RESOLVED but not USER_CONFIRMED", () => {
    const applied = selectRulePacks(
      contextFor({ resolvedJurisdictionId: "us-ca-los-angeles-county", resolutionStatus: "RESOLVED" }),
      LOCAL_REGISTRY
    );
    expect(applied.some((a) => a.layer === "LOCAL")).toBe(false);
  });

  it("does not select the fixture pack when USER_CONFIRMED but the resolved id differs from the fixture's canonical id", () => {
    const applied = selectRulePacks(
      contextFor({ resolvedJurisdictionId: "us-ca", resolutionStatus: "USER_CONFIRMED" }),
      LOCAL_REGISTRY
    );
    expect(applied.some((a) => a.layer === "LOCAL")).toBe(false);
  });

  it("does not select a PROVISIONAL local pack even when USER_CONFIRMED + a matching canonical id", () => {
    const applied = selectRulePacks(
      contextFor({ resolvedJurisdictionId: "us-ca-los-angeles-county", resolutionStatus: "USER_CONFIRMED" }),
      [FIXTURE_PROVISIONAL_LOCAL_RULE_PACK]
    );
    expect(applied.some((a) => a.layer === "LOCAL")).toBe(false);
  });

  it("does not select a LOCAL pack from raw free-text jurisdiction 'Los Angeles County' alone (resolutionStatus/resolvedJurisdictionId absent)", () => {
    const applied = selectRulePacks(
      contextFor({ jurisdiction: "Los Angeles County, CA", resolvedJurisdictionId: null, resolutionStatus: "UNRESOLVED" }),
      LOCAL_REGISTRY
    );
    expect(applied.some((a) => a.layer === "LOCAL")).toBe(false);
  });

  it("does not select a LOCAL pack from a raw address indicating Marina del Rey alone (no trusted resolution)", () => {
    const applied = selectRulePacks(
      contextFor({ jurisdiction: "Marina del Rey, CA", resolvedJurisdictionId: null, resolutionStatus: "UNRESOLVED" }),
      LOCAL_REGISTRY
    );
    expect(applied.some((a) => a.layer === "LOCAL")).toBe(false);
  });
});

describe("selectRulePacks — STATE + LOCAL composition (injected fixture only)", () => {
  it("orders the real California STATE pack at position 0 and the fixture LOCAL pack at position 1", () => {
    const applied = selectRulePacks(
      contextFor({ resolvedJurisdictionId: "us-ca-los-angeles-county", resolutionStatus: "USER_CONFIRMED" }),
      [FIXTURE_LOCAL_RULE_PACK]
    );

    expect(applied).toHaveLength(2);
    expect(applied[0]).toMatchObject({ layer: "STATE", position: 0, jurisdictionId: null });
    expect(applied[0].pack.id).toBe("california-building-adu");
    expect(applied[1]).toMatchObject({
      layer: "LOCAL",
      position: 1,
      jurisdictionId: "us-ca-los-angeles-county",
    });
    expect(applied[1].pack.id).toBe(FIXTURE_LOCAL_RULE_PACK.id);
  });
});
