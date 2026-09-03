import { describe, expect, it } from "vitest";
import { resolveStateJurisdiction } from "../state";
import { MARINA_DEL_REY_GEOGRAPHY, OTHER_STATE_GEOGRAPHY, SANTA_MONICA_GEOGRAPHY } from "./fixtures";

describe("resolveStateJurisdiction", () => {
  it("resolves California geography to us-ca", () => {
    expect(resolveStateJurisdiction(MARINA_DEL_REY_GEOGRAPHY)).toBe("us-ca");
  });

  it("resolves a different California geography (Santa Monica) to us-ca too", () => {
    expect(resolveStateJurisdiction(SANTA_MONICA_GEOGRAPHY)).toBe("us-ca");
  });

  it("does not resolve a non-California state", () => {
    expect(resolveStateJurisdiction(OTHER_STATE_GEOGRAPHY)).toBeNull();
  });

  it("does not resolve an unknown/empty state name", () => {
    expect(resolveStateJurisdiction({ stateName: "", countyName: "" })).toBeNull();
  });
});
