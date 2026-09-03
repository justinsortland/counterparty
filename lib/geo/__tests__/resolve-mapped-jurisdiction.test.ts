import { describe, expect, it } from "vitest";
import { resolveMappedJurisdiction } from "../resolve-mapped-jurisdiction";
import { AHJ_MAPPINGS, MARINA_DEL_REY_LA_COUNTY_MAPPING } from "../mappings";
import {
  FIXTURE_DUPLICATE_HUMAN_REVIEWED_MAPPING,
  FIXTURE_PROVISIONAL_MAPPING,
  MARINA_DEL_REY_GEOGRAPHY,
  OTHER_STATE_GEOGRAPHY,
  SANTA_MONICA_GEOGRAPHY,
  WRONG_CDP_GEOGRAPHY,
  WRONG_COUNTY_GEOGRAPHY,
} from "./fixtures";

describe("resolveMappedJurisdiction — Marina del Rey pilot mapping", () => {
  it("resolves the confirmed Marina del Rey geography to the LA County canonical jurisdiction id", () => {
    const result = resolveMappedJurisdiction(MARINA_DEL_REY_GEOGRAPHY);
    expect(result).toEqual({
      status: "RESOLVED",
      jurisdictionId: "us-ca-los-angeles-county",
      mapping: MARINA_DEL_REY_LA_COUNTY_MAPPING,
    });
  });

  it("does not match when the geography carries an incorporated-place match (unincorporated invariant)", () => {
    const geography = { ...MARINA_DEL_REY_GEOGRAPHY, incorporatedPlaceName: "Some City" };
    expect(resolveMappedJurisdiction(geography)).toEqual({ status: "NONE" });
  });

  it("does not match the wrong county", () => {
    expect(resolveMappedJurisdiction(WRONG_COUNTY_GEOGRAPHY)).toEqual({ status: "NONE" });
  });

  it("does not match the wrong CDP identifier", () => {
    expect(resolveMappedJurisdiction(WRONG_CDP_GEOGRAPHY)).toEqual({ status: "NONE" });
  });

  it("does not match an unrelated state's geography", () => {
    expect(resolveMappedJurisdiction(OTHER_STATE_GEOGRAPHY)).toEqual({ status: "NONE" });
  });
});

describe("resolveMappedJurisdiction — Santa Monica control (incorporated place)", () => {
  it("does not resolve the incorporated Santa Monica geography to the LA County pilot mapping", () => {
    const result = resolveMappedJurisdiction(SANTA_MONICA_GEOGRAPHY);
    expect(result).toEqual({ status: "NONE" });
  });
});

describe("resolveMappedJurisdiction — raw-string anti-regression", () => {
  // Critical safety test: a raw address/jurisdiction string containing
  // "Marina del Rey" must never, by itself, produce us-ca-los-angeles-
  // county. The mapping function only accepts structured ResolvedGeography
  // — there is no code path here that even accepts a raw string, so a
  // free-text string built to merely look like it should match must not
  // resolve anything through any structural coincidence either.
  it("a raw address string containing 'Marina del Rey' as a substring of an otherwise-correct county does not match (no substring/.includes() matching)", () => {
    const spoofedGeography = {
      stateName: "California",
      countyName: "Los Angeles County",
      // Deliberately NOT the exact confirmed CDP name "Marina del Rey CDP"
      // — a raw address-derived string that merely contains the phrase.
      censusDesignatedPlaceName: "123 Main St, Marina del Rey, CA 90292",
    };
    expect(resolveMappedJurisdiction(spoofedGeography)).toEqual({ status: "NONE" });
  });

  it("a stateName/countyName built directly from raw address text does not resolve", () => {
    const spoofedGeography = {
      stateName: "123 Main St, Marina del Rey, CA 90292",
      countyName: "123 Main St, Marina del Rey, CA 90292",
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
      selector: { ...MARINA_DEL_REY_LA_COUNTY_MAPPING.selector, countyName: "Nowhere County" },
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
