import { describe, expect, it } from "vitest";
import { resolveMappedJurisdiction } from "../resolve-mapped-jurisdiction";
import { AHJ_MAPPINGS, EAST_LOS_ANGELES_LA_COUNTY_MAPPING, MARINA_DEL_REY_LA_COUNTY_MAPPING } from "../mappings";
import {
  EAST_LOS_ANGELES_GEOGRAPHY,
  EAST_LOS_ANGELES_GEOGRAPHY_WRONG_CDP_FIPS,
  FIXTURE_DUPLICATE_HUMAN_REVIEWED_MAPPING,
  FIXTURE_PROVISIONAL_MAPPING,
  MARINA_DEL_REY_GEOGRAPHY,
  MARINA_DEL_REY_GEOGRAPHY_WRONG_CDP_FIPS,
  MARINA_DEL_REY_GEOGRAPHY_WRONG_COUNTY_FIPS,
  OTHER_STATE_GEOGRAPHY,
  SANTA_MONICA_GEOGRAPHY,
  WRONG_CDP_GEOGRAPHY,
  WRONG_COUNTY_GEOGRAPHY,
} from "./fixtures";

describe("resolveMappedJurisdiction — Marina del Rey pilot mapping", () => {
  it("resolves the confirmed Marina del Rey geography (exact FIPS match) to the LA County canonical jurisdiction id", () => {
    const result = resolveMappedJurisdiction(MARINA_DEL_REY_GEOGRAPHY);
    expect(result).toEqual({
      status: "RESOLVED",
      jurisdictionId: "us-ca-los-angeles-county",
      mapping: MARINA_DEL_REY_LA_COUNTY_MAPPING,
    });
  });

  it("does not match when the geography carries an incorporated-place FIPS (unincorporated invariant)", () => {
    const geography = {
      ...MARINA_DEL_REY_GEOGRAPHY,
      incorporatedPlaceName: "Some City",
      incorporatedPlaceFips: "99999",
    };
    expect(resolveMappedJurisdiction(geography)).toEqual({ status: "NONE" });
  });

  it("does not match the wrong county FIPS", () => {
    expect(resolveMappedJurisdiction(WRONG_COUNTY_GEOGRAPHY)).toEqual({ status: "NONE" });
  });

  it("does not match the wrong CDP FIPS", () => {
    expect(resolveMappedJurisdiction(WRONG_CDP_GEOGRAPHY)).toEqual({ status: "NONE" });
  });

  it("does not match an unrelated state's geography", () => {
    expect(resolveMappedJurisdiction(OTHER_STATE_GEOGRAPHY)).toEqual({ status: "NONE" });
  });
});

describe("resolveMappedJurisdiction — East Los Angeles mapping", () => {
  it("resolves the confirmed East Los Angeles geography (exact FIPS match) to the LA County canonical jurisdiction id", () => {
    const result = resolveMappedJurisdiction(EAST_LOS_ANGELES_GEOGRAPHY);
    expect(result).toEqual({
      status: "RESOLVED",
      jurisdictionId: "us-ca-los-angeles-county",
      mapping: EAST_LOS_ANGELES_LA_COUNTY_MAPPING,
    });
  });

  it("does not match the wrong CDP FIPS", () => {
    expect(resolveMappedJurisdiction(EAST_LOS_ANGELES_GEOGRAPHY_WRONG_CDP_FIPS)).toEqual({ status: "NONE" });
  });

  it("does not match when the geography carries an incorporated-place FIPS (unincorporated invariant)", () => {
    const geography = {
      ...EAST_LOS_ANGELES_GEOGRAPHY,
      incorporatedPlaceName: "Some City",
      incorporatedPlaceFips: "99999",
    };
    expect(resolveMappedJurisdiction(geography)).toEqual({ status: "NONE" });
  });

  it("does not match an unrelated county's geography", () => {
    const geography = { ...EAST_LOS_ANGELES_GEOGRAPHY, countyFips: "999" };
    expect(resolveMappedJurisdiction(geography)).toEqual({ status: "NONE" });
  });

  it("correct names + wrong censusDesignatedPlaceFips does not match (names cannot rescue wrong identifiers)", () => {
    expect(EAST_LOS_ANGELES_GEOGRAPHY_WRONG_CDP_FIPS.censusDesignatedPlaceName).toBe("East Los Angeles CDP");
    expect(EAST_LOS_ANGELES_GEOGRAPHY_WRONG_CDP_FIPS.countyName).toBe("Los Angeles County");
    expect(resolveMappedJurisdiction(EAST_LOS_ANGELES_GEOGRAPHY_WRONG_CDP_FIPS)).toEqual({ status: "NONE" });
  });

  it("a mismatched/strange place-name string with the correct East Los Angeles FIPS still resolves (names are not load-bearing either way)", () => {
    const geography = { ...EAST_LOS_ANGELES_GEOGRAPHY, censusDesignatedPlaceName: "Totally Different Name" };
    expect(resolveMappedJurisdiction(geography)).toEqual({
      status: "RESOLVED",
      jurisdictionId: "us-ca-los-angeles-county",
      mapping: EAST_LOS_ANGELES_LA_COUNTY_MAPPING,
    });
  });
});

describe("resolveMappedJurisdiction — Marina del Rey and East Los Angeles do not cross-match", () => {
  it("Marina del Rey geography does not match the East Los Angeles mapping", () => {
    const result = resolveMappedJurisdiction(MARINA_DEL_REY_GEOGRAPHY, [EAST_LOS_ANGELES_LA_COUNTY_MAPPING]);
    expect(result).toEqual({ status: "NONE" });
  });

  it("East Los Angeles geography does not match the Marina del Rey mapping", () => {
    const result = resolveMappedJurisdiction(EAST_LOS_ANGELES_GEOGRAPHY, [MARINA_DEL_REY_LA_COUNTY_MAPPING]);
    expect(result).toEqual({ status: "NONE" });
  });

  it("both real mappings together still resolve each geography to exactly its own mapping (no ambiguity)", () => {
    const marinaResult = resolveMappedJurisdiction(MARINA_DEL_REY_GEOGRAPHY, AHJ_MAPPINGS);
    const eastLaResult = resolveMappedJurisdiction(EAST_LOS_ANGELES_GEOGRAPHY, AHJ_MAPPINGS);
    expect(marinaResult).toEqual({
      status: "RESOLVED",
      jurisdictionId: "us-ca-los-angeles-county",
      mapping: MARINA_DEL_REY_LA_COUNTY_MAPPING,
    });
    expect(eastLaResult).toEqual({
      status: "RESOLVED",
      jurisdictionId: "us-ca-los-angeles-county",
      mapping: EAST_LOS_ANGELES_LA_COUNTY_MAPPING,
    });
  });
});

describe("resolveMappedJurisdiction — unsupported LA County CDP still falls back safely", () => {
  it("a CDP in LA County that matches neither curated mapping resolves to NONE (no local match invented) against the real registry", () => {
    expect(resolveMappedJurisdiction(WRONG_CDP_GEOGRAPHY, AHJ_MAPPINGS)).toEqual({ status: "NONE" });
  });
});

describe("resolveMappedJurisdiction — names cannot rescue wrong identifiers", () => {
  it("correct names + wrong countyFips does not match", () => {
    // All human-readable name fields (state/county/CDP) are the real,
    // correct Marina del Rey names — only the load-bearing countyFips is
    // wrong (synthetic sentinel, not a real FIPS code).
    expect(MARINA_DEL_REY_GEOGRAPHY_WRONG_COUNTY_FIPS.countyName).toBe("Los Angeles County");
    expect(MARINA_DEL_REY_GEOGRAPHY_WRONG_COUNTY_FIPS.stateName).toBe("California");
    expect(MARINA_DEL_REY_GEOGRAPHY_WRONG_COUNTY_FIPS.censusDesignatedPlaceName).toBe("Marina del Rey CDP");
    expect(resolveMappedJurisdiction(MARINA_DEL_REY_GEOGRAPHY_WRONG_COUNTY_FIPS)).toEqual({ status: "NONE" });
  });

  it("correct names + wrong censusDesignatedPlaceFips does not match", () => {
    expect(MARINA_DEL_REY_GEOGRAPHY_WRONG_CDP_FIPS.censusDesignatedPlaceName).toBe("Marina del Rey CDP");
    expect(resolveMappedJurisdiction(MARINA_DEL_REY_GEOGRAPHY_WRONG_CDP_FIPS)).toEqual({ status: "NONE" });
  });
});

describe("resolveMappedJurisdiction — Santa Monica control (incorporated place)", () => {
  it("does not resolve the incorporated Santa Monica geography to the LA County pilot mapping", () => {
    const result = resolveMappedJurisdiction(SANTA_MONICA_GEOGRAPHY);
    expect(result).toEqual({ status: "NONE" });
  });

  it("still does not resolve even if the incorporated place's display name is swapped away from 'Santa Monica' — proving rejection is driven by incorporatedPlaceFips presence, not the name string", () => {
    const geographyWithSwappedName = {
      ...SANTA_MONICA_GEOGRAPHY,
      incorporatedPlaceName: "Totally Different City Name",
    };
    // Same FIPS facts as the real control (state 06, county 037,
    // incorporatedPlaceFips 70000, no CDP FIPS) — only the display name
    // changed. If names were load-bearing, changing the name away from
    // "Santa Monica" might change matching behavior; it must not.
    expect(resolveMappedJurisdiction(geographyWithSwappedName)).toEqual({ status: "NONE" });
  });
});

describe("resolveMappedJurisdiction — raw-string anti-regression", () => {
  // Critical safety test: a raw address/jurisdiction string containing
  // "Marina del Rey" must never, by itself, produce us-ca-los-angeles-
  // county. Matching is FIPS-only, so display-name fields (even ones built
  // directly from raw address text) can never influence the result.
  it("a raw address string used as the CDP display name does not match when the FIPS identifier is absent", () => {
    const spoofedGeography = {
      stateName: "California",
      countyName: "Los Angeles County",
      stateFips: "06",
      countyFips: "037",
      // Deliberately raw address-looking text in the *display* name field,
      // with no corresponding censusDesignatedPlaceFips — the selector
      // requires the FIPS identifier, which is simply absent here.
      censusDesignatedPlaceName: "123 Main St, Marina del Rey, CA 90292",
    };
    expect(resolveMappedJurisdiction(spoofedGeography)).toEqual({ status: "NONE" });
  });

  it("raw address text placed directly into the FIPS fields does not resolve (plain equality, no substring/.includes() matching)", () => {
    const spoofedGeography = {
      stateName: "123 Main St, Marina del Rey, CA 90292",
      countyName: "123 Main St, Marina del Rey, CA 90292",
      stateFips: "123 Main St, Marina del Rey, CA 90292",
      countyFips: "123 Main St, Marina del Rey, CA 90292",
    };
    expect(resolveMappedJurisdiction(spoofedGeography)).toEqual({ status: "NONE" });
  });

  it("resolveMappedJurisdiction's first parameter is the structured geography, not a raw string", () => {
    // Function.length only counts parameters before the first default value
    // (mappings has a default), so this confirms geography is a required,
    // non-defaulted first parameter — passing a raw string in its place is
    // a type error, not a runtime string-match path.
    expect(resolveMappedJurisdiction.length).toBe(1);
  });
});

describe("resolveMappedJurisdiction — human-review gate", () => {
  it("a HUMAN_REVIEWED mapping is eligible for trusted resolution", () => {
    const result = resolveMappedJurisdiction(MARINA_DEL_REY_GEOGRAPHY, [MARINA_DEL_REY_LA_COUNTY_MAPPING]);
    expect(result.status).toBe("RESOLVED");
  });

  it("a PROVISIONAL-only matching mapping is never trusted", () => {
    const result = resolveMappedJurisdiction(MARINA_DEL_REY_GEOGRAPHY, [FIXTURE_PROVISIONAL_MAPPING]);
    expect(result).toEqual({ status: "NONE" });
  });

  it("a PROVISIONAL match alongside an unrelated non-matching HUMAN_REVIEWED mapping still resolves to NONE, not the provisional mapping", () => {
    const unrelatedMapping = {
      ...MARINA_DEL_REY_LA_COUNTY_MAPPING,
      id: "ahj:test-fixture:unrelated",
      selector: { ...MARINA_DEL_REY_LA_COUNTY_MAPPING.selector, countyFips: "999" },
    };
    const result = resolveMappedJurisdiction(MARINA_DEL_REY_GEOGRAPHY, [FIXTURE_PROVISIONAL_MAPPING, unrelatedMapping]);
    expect(result).toEqual({ status: "NONE" });
  });
});

describe("resolveMappedJurisdiction — ambiguity", () => {
  it("returns AMBIGUOUS when more than one HUMAN_REVIEWED mapping matches the same geography", () => {
    const result = resolveMappedJurisdiction(MARINA_DEL_REY_GEOGRAPHY, [
      MARINA_DEL_REY_LA_COUNTY_MAPPING,
      FIXTURE_DUPLICATE_HUMAN_REVIEWED_MAPPING,
    ]);
    expect(result.status).toBe("AMBIGUOUS");
    if (result.status === "AMBIGUOUS") {
      expect(result.candidates).toHaveLength(2);
    }
  });
});

describe("resolveMappedJurisdiction — real checked-in registry default", () => {
  it("defaults to the real AHJ_MAPPINGS registry when no mappings argument is supplied", () => {
    const result = resolveMappedJurisdiction(MARINA_DEL_REY_GEOGRAPHY);
    expect(result.status).toBe("RESOLVED");
    expect(AHJ_MAPPINGS).toContain(MARINA_DEL_REY_LA_COUNTY_MAPPING);
  });
});
