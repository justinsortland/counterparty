import { describe, expect, it } from "vitest";
import { RULE_PACKS, selectRulePack, selectRulePacks } from "../select-pack";
import type { SelectRulePacksContext } from "../select-pack";
import { validateRulePackRegistry } from "../validate-pack";
import { CALIFORNIA_BUILDING_ADU_PACK } from "../california-building-adu";
import { LOS_ANGELES_COUNTY_BUILDING_ADU_PACK } from "../los-angeles-county-building-adu";
import { composeReviewedRules } from "../reviewed-rules";
import {
  FIXTURE_LOCAL_RULE_PACK,
  FIXTURE_LOCAL_RULE_PACK_REQUIRING_COASTAL_OUTSIDE,
  FIXTURE_PROVISIONAL_LOCAL_RULE_PACK,
} from "./fixtures";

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

  it("contains exactly one production LOCAL pack — the approved Los Angeles County ADU pack", () => {
    const localPacks = RULE_PACKS.filter((pack) => pack.layer === "LOCAL");
    expect(localPacks).toHaveLength(1);
    expect(localPacks[0]).toBe(LOS_ANGELES_COUNTY_BUILDING_ADU_PACK);
    expect(localPacks[0].id).toBe("los-angeles-county-building-adu");
    expect(localPacks[0].version).toBe("v1");
    expect(localPacks[0].jurisdictionId).toBe("us-ca-los-angeles-county");
    expect(localPacks[0].reviewStatus).toBe("HUMAN_REVIEWED");
    expect(localPacks[0].applicabilityFacts).toEqual([{ key: "coastal-zone", equals: "OUTSIDE" }]);
  });

  it("contains exactly one production STATE pack — the existing California pack, unchanged", () => {
    const statePacks = RULE_PACKS.filter((pack) => pack.layer === "STATE");
    expect(statePacks).toHaveLength(1);
    expect(statePacks[0]).toBe(CALIFORNIA_BUILDING_ADU_PACK);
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

describe("selectRulePacks — production LOCAL branch (real Los Angeles County pack, against the REAL production registry)", () => {
  const CONFIRMED_LA_COUNTY = {
    resolvedJurisdictionId: "us-ca-los-angeles-county" as const,
    resolutionStatus: "USER_CONFIRMED" as const,
  };

  it("selects the real STATE pack at position 0 and the real Los Angeles County LOCAL pack at position 1 when USER_CONFIRMED + coastal-zone OUTSIDE + building-adu", () => {
    const applied = selectRulePacks(
      contextFor({ ...CONFIRMED_LA_COUNTY, applicabilityFacts: { "coastal-zone": "OUTSIDE" } })
    );

    expect(applied).toHaveLength(2);
    expect(applied[0]).toMatchObject({ layer: "STATE", position: 0, jurisdictionId: null });
    expect(applied[0].pack.id).toBe("california-building-adu");
    expect(applied[1]).toMatchObject({
      layer: "LOCAL",
      position: 1,
      jurisdictionId: "us-ca-los-angeles-county",
    });
    expect(applied[1].pack.id).toBe("los-angeles-county-building-adu");

    const composedRuleIds = composeReviewedRules(applied).map((r) => r.id);
    expect(composedRuleIds).toEqual([
      "rule:california:building-adu:setback",
      "rule:california:building-adu:height",
      "rule:california:building-adu:los-angeles-county-rental-duration",
    ]);
  });

  it("omits the LOCAL pack (STATE only) when coastal-zone is INSIDE (Marina del Rey is excluded by this gate)", () => {
    const applied = selectRulePacks(
      contextFor({ ...CONFIRMED_LA_COUNTY, applicabilityFacts: { "coastal-zone": "INSIDE" } })
    );
    expect(applied).toHaveLength(1);
    expect(applied[0].layer).toBe("STATE");
  });

  it("omits the LOCAL pack (STATE only) when the coastal-zone fact is missing entirely (fails closed to UNKNOWN)", () => {
    const applied = selectRulePacks(contextFor(CONFIRMED_LA_COUNTY));
    expect(applied).toHaveLength(1);
    expect(applied[0].layer).toBe("STATE");
  });

  it("omits the LOCAL pack (STATE only) when RESOLVED but not USER_CONFIRMED, even with coastal-zone OUTSIDE", () => {
    const applied = selectRulePacks(
      contextFor({
        resolvedJurisdictionId: "us-ca-los-angeles-county",
        resolutionStatus: "RESOLVED",
        applicabilityFacts: { "coastal-zone": "OUTSIDE" },
      })
    );
    expect(applied).toHaveLength(1);
    expect(applied[0].layer).toBe("STATE");
  });

  it("omits the LOCAL pack (STATE only) for a non-matching resolved local jurisdiction id, even with coastal-zone OUTSIDE", () => {
    const applied = selectRulePacks(
      contextFor({
        resolvedJurisdictionId: "us-ca",
        resolutionStatus: "USER_CONFIRMED",
        applicabilityFacts: { "coastal-zone": "OUTSIDE" },
      })
    );
    expect(applied).toHaveLength(1);
    expect(applied[0].layer).toBe("STATE");
  });

  it("omits the LOCAL pack for a non-building-adu review profile, even with USER_CONFIRMED + coastal-zone OUTSIDE", () => {
    const applied = selectRulePacks(
      contextFor({
        ...CONFIRMED_LA_COUNTY,
        reviewProfileId: "electrical",
        applicabilityFacts: { "coastal-zone": "OUTSIDE" },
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

// ---------------------------------------------------------------------------
// Coastal Zone applicability-fact gating — Commit 2 of the geographic-
// applicability-facts milestone. All cases use the test-only
// FIXTURE_LOCAL_RULE_PACK_REQUIRING_COASTAL_OUTSIDE registry — never
// production-reachable (see the "production LOCAL branch" and "RULE_PACKS
// registry" describe blocks above/below, which assert the real registry has
// zero LOCAL packs regardless of this fixture's existence).
// ---------------------------------------------------------------------------
describe("selectRulePacks — Coastal Zone applicability-fact gating (injected fixture only)", () => {
  const GATED_LOCAL_REGISTRY = [FIXTURE_LOCAL_RULE_PACK_REQUIRING_COASTAL_OUTSIDE];
  const CONFIRMED_LA_COUNTY = {
    resolvedJurisdictionId: "us-ca-los-angeles-county" as const,
    resolutionStatus: "USER_CONFIRMED" as const,
  };

  it("selects the LOCAL pack when USER_CONFIRMED + LA County + coastal-zone OUTSIDE", () => {
    const applied = selectRulePacks(
      contextFor({ ...CONFIRMED_LA_COUNTY, applicabilityFacts: { "coastal-zone": "OUTSIDE" } }),
      GATED_LOCAL_REGISTRY
    );
    const local = applied.find((a) => a.layer === "LOCAL");
    expect(local).toBeDefined();
    expect(local?.pack.id).toBe(FIXTURE_LOCAL_RULE_PACK_REQUIRING_COASTAL_OUTSIDE.id);
  });

  it("omits the LOCAL pack when USER_CONFIRMED + LA County + coastal-zone INSIDE", () => {
    const applied = selectRulePacks(
      contextFor({ ...CONFIRMED_LA_COUNTY, applicabilityFacts: { "coastal-zone": "INSIDE" } }),
      GATED_LOCAL_REGISTRY
    );
    expect(applied.some((a) => a.layer === "LOCAL")).toBe(false);
  });

  it("omits the LOCAL pack when USER_CONFIRMED + LA County + the fact is missing entirely (effectively UNKNOWN)", () => {
    const applied = selectRulePacks(contextFor(CONFIRMED_LA_COUNTY), GATED_LOCAL_REGISTRY);
    expect(applied.some((a) => a.layer === "LOCAL")).toBe(false);
  });

  it("omits the LOCAL pack for a malformed/unrecognized normalized fact value (fails closed, not treated as a wildcard match)", () => {
    const applied = selectRulePacks(
      contextFor({
        ...CONFIRMED_LA_COUNTY,
        applicabilityFacts: { "coastal-zone": "SOMETHING_ELSE" as never },
      }),
      GATED_LOCAL_REGISTRY
    );
    expect(applied.some((a) => a.layer === "LOCAL")).toBe(false);
  });

  it("omits the LOCAL pack when RESOLVED but not USER_CONFIRMED, even with coastal-zone OUTSIDE", () => {
    const applied = selectRulePacks(
      contextFor({
        resolvedJurisdictionId: "us-ca-los-angeles-county",
        resolutionStatus: "RESOLVED",
        applicabilityFacts: { "coastal-zone": "OUTSIDE" },
      }),
      GATED_LOCAL_REGISTRY
    );
    expect(applied.some((a) => a.layer === "LOCAL")).toBe(false);
  });

  it("omits the LOCAL pack when the confirmed jurisdiction id does not match the pack's, even with coastal-zone OUTSIDE", () => {
    const applied = selectRulePacks(
      contextFor({
        resolvedJurisdictionId: "us-ca",
        resolutionStatus: "USER_CONFIRMED",
        applicabilityFacts: { "coastal-zone": "OUTSIDE" },
      }),
      GATED_LOCAL_REGISTRY
    );
    expect(applied.some((a) => a.layer === "LOCAL")).toBe(false);
  });

  it("omits a PROVISIONAL local pack even with USER_CONFIRMED + LA County + coastal-zone OUTSIDE", () => {
    const provisionalGatedPack = { ...FIXTURE_LOCAL_RULE_PACK_REQUIRING_COASTAL_OUTSIDE, reviewStatus: "PROVISIONAL" as const };
    const applied = selectRulePacks(
      contextFor({ ...CONFIRMED_LA_COUNTY, applicabilityFacts: { "coastal-zone": "OUTSIDE" } }),
      [provisionalGatedPack]
    );
    expect(applied.some((a) => a.layer === "LOCAL")).toBe(false);
  });

  it("does not affect the unconditional FIXTURE_LOCAL_RULE_PACK (no applicabilityFacts requirement) even when applicabilityFacts is absent from context", () => {
    const applied = selectRulePacks(contextFor(CONFIRMED_LA_COUNTY), [FIXTURE_LOCAL_RULE_PACK]);
    const local = applied.find((a) => a.layer === "LOCAL");
    expect(local?.pack.id).toBe(FIXTURE_LOCAL_RULE_PACK.id);
  });
});

describe("selectRulePacks — California STATE no-regression under Coastal Zone gating (Commit 2)", () => {
  it("the real California STATE pack applies identically regardless of applicabilityFacts on the context", () => {
    const withoutFacts = selectRulePacks(contextFor());
    const withFacts = selectRulePacks(
      contextFor({ applicabilityFacts: { "coastal-zone": "INSIDE" } })
    );
    const stateWithout = withoutFacts.find((a) => a.layer === "STATE");
    const stateWith = withFacts.find((a) => a.layer === "STATE");

    expect(stateWith).toBeDefined();
    expect(stateWith?.pack.id).toBe(stateWithout?.pack.id);
    expect(stateWith?.pack.version).toBe(stateWithout?.pack.version);
    expect(stateWith?.pack.rules).toEqual(stateWithout?.pack.rules);
    expect(stateWith?.position).toBe(0);
    expect(stateWith?.jurisdictionId).toBeNull();
  });

  it("the real California STATE pack declares no applicabilityFacts requirement", () => {
    const applied = selectRulePacks(contextFor());
    const statePack = applied.find((a) => a.layer === "STATE")?.pack;
    expect(statePack?.applicabilityFacts).toBeUndefined();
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
