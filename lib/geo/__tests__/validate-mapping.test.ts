import { describe, expect, it } from "vitest";
import { validateAhjMapping, validateAhjMappingRegistry } from "../validate-mapping";
import { AHJ_MAPPINGS, EAST_LOS_ANGELES_LA_COUNTY_MAPPING, MARINA_DEL_REY_LA_COUNTY_MAPPING } from "../mappings";
import type { AhjMapping } from "../types";
import { FIXTURE_PROVISIONAL_MAPPING } from "./fixtures";

describe("validateAhjMapping — real pilot mapping", () => {
  it("is valid with zero errors", () => {
    expect(validateAhjMapping(MARINA_DEL_REY_LA_COUNTY_MAPPING)).toEqual([]);
  });
});

describe("validateAhjMapping — real East Los Angeles mapping", () => {
  it("is valid with zero errors", () => {
    expect(validateAhjMapping(EAST_LOS_ANGELES_LA_COUNTY_MAPPING)).toEqual([]);
  });
});

describe("validateAhjMapping — synthetic fixture mapping", () => {
  it("is valid with zero errors", () => {
    expect(validateAhjMapping(FIXTURE_PROVISIONAL_MAPPING)).toEqual([]);
  });
});

describe("validateAhjMapping — failure detection", () => {
  it("flags an unknown jurisdictionId", () => {
    const broken = { ...MARINA_DEL_REY_LA_COUNTY_MAPPING, jurisdictionId: "not-a-real-id" } as unknown as AhjMapping;
    const errors = validateAhjMapping(broken);
    expect(errors.some((e) => e.includes("not a known JurisdictionId"))).toBe(true);
  });

  it("flags an empty displayName", () => {
    const broken: AhjMapping = { ...MARINA_DEL_REY_LA_COUNTY_MAPPING, displayName: "" };
    const errors = validateAhjMapping(broken);
    expect(errors.some((e) => e.includes("displayName must be non-empty"))).toBe(true);
  });

  it("flags an unknown reviewStatus", () => {
    const broken = { ...MARINA_DEL_REY_LA_COUNTY_MAPPING, reviewStatus: "NOT_A_REAL_STATUS" } as unknown as AhjMapping;
    const errors = validateAhjMapping(broken);
    expect(errors.some((e) => e.includes("unknown reviewStatus"))).toBe(true);
  });

  it("flags a non-HTTPS sourceUrl", () => {
    const broken: AhjMapping = { ...MARINA_DEL_REY_LA_COUNTY_MAPPING, sourceUrl: "http://lacounty.gov/insecure" };
    const errors = validateAhjMapping(broken);
    expect(errors.some((e) => e.includes("not an allowed HTTPS official-domain URL"))).toBe(true);
  });

  it("flags a sourceUrl outside the government domain allowlist", () => {
    const broken: AhjMapping = { ...MARINA_DEL_REY_LA_COUNTY_MAPPING, sourceUrl: "https://example.com/not-official" };
    const errors = validateAhjMapping(broken);
    expect(errors.some((e) => e.includes("not an allowed HTTPS official-domain URL"))).toBe(true);
  });

  it("accepts an HTTPS lacounty.gov subdomain not equal to the base domain", () => {
    const ok: AhjMapping = { ...MARINA_DEL_REY_LA_COUNTY_MAPPING, sourceUrl: "https://planning.lacounty.gov/faqs/" };
    expect(validateAhjMapping(ok)).toEqual([]);
  });

  it("flags a missing selector.stateFips", () => {
    const broken: AhjMapping = {
      ...MARINA_DEL_REY_LA_COUNTY_MAPPING,
      selector: { ...MARINA_DEL_REY_LA_COUNTY_MAPPING.selector, stateFips: "" },
    };
    const errors = validateAhjMapping(broken);
    expect(errors.some((e) => e.includes("selector.stateFips must be non-empty"))).toBe(true);
  });

  it("flags a missing selector.countyFips", () => {
    const broken: AhjMapping = {
      ...MARINA_DEL_REY_LA_COUNTY_MAPPING,
      selector: { ...MARINA_DEL_REY_LA_COUNTY_MAPPING.selector, countyFips: "" },
    };
    const errors = validateAhjMapping(broken);
    expect(errors.some((e) => e.includes("selector.countyFips must be non-empty"))).toBe(true);
  });
});

describe("validateAhjMappingRegistry", () => {
  it("passes for the real checked-in registry (both entries)", () => {
    expect(validateAhjMappingRegistry(AHJ_MAPPINGS)).toEqual([]);
    expect(AHJ_MAPPINGS).toHaveLength(2);
  });

  it("flags duplicate mapping ids across a registry", () => {
    const errors = validateAhjMappingRegistry([MARINA_DEL_REY_LA_COUNTY_MAPPING, MARINA_DEL_REY_LA_COUNTY_MAPPING]);
    expect(errors.some((e) => e.includes("duplicate mapping id"))).toBe(true);
  });

  it("does not flag the two distinct, real mapping ids as duplicates", () => {
    const errors = validateAhjMappingRegistry([MARINA_DEL_REY_LA_COUNTY_MAPPING, EAST_LOS_ANGELES_LA_COUNTY_MAPPING]);
    expect(errors.some((e) => e.includes("duplicate mapping id"))).toBe(false);
  });
});
