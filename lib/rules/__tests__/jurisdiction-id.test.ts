import { describe, expect, it } from "vitest";
import { isJurisdictionId, JURISDICTION_IDS } from "../types";

describe("JURISDICTION_IDS / isJurisdictionId", () => {
  it("contains exactly the expected canonical jurisdiction ids", () => {
    expect(JURISDICTION_IDS).toEqual(["us-ca", "us-ca-los-angeles-county"]);
  });

  it("treats 'us-ca' as a valid JurisdictionId", () => {
    expect(isJurisdictionId("us-ca")).toBe(true);
  });

  it("treats 'us-ca-los-angeles-county' as a valid JurisdictionId", () => {
    expect(isJurisdictionId("us-ca-los-angeles-county")).toBe(true);
  });

  it("rejects the un-approved 'us-ca-la-county-marina-del-rey' form", () => {
    expect(isJurisdictionId("us-ca-la-county-marina-del-rey")).toBe(false);
  });

  it("rejects an unknown jurisdiction id", () => {
    expect(isJurisdictionId("us-ny")).toBe(false);
  });

  it("rejects an empty string", () => {
    expect(isJurisdictionId("")).toBe(false);
  });
});
