import { describe, expect, it } from "vitest";
import {
  isResolutionSource,
  RESOLUTION_SOURCES,
  resolutionInvalidationForAddressChange,
} from "../resolution";

describe("RESOLUTION_SOURCES / isResolutionSource", () => {
  it("contains exactly the three expected closed-union values", () => {
    expect(RESOLUTION_SOURCES).toEqual(["census+curated-mapping", "census", "user-confirmed"]);
  });

  it("accepts 'census+curated-mapping'", () => {
    expect(isResolutionSource("census+curated-mapping")).toBe(true);
  });

  it("accepts 'census' (Commit 2: automatic state-only resolution, no curated mapping participated)", () => {
    expect(isResolutionSource("census")).toBe(true);
  });

  it("accepts 'user-confirmed'", () => {
    expect(isResolutionSource("user-confirmed")).toBe(true);
  });

  it("rejects an arbitrary string", () => {
    expect(isResolutionSource("legacy-free-text")).toBe(false);
  });
});

describe("resolutionInvalidationForAddressChange", () => {
  it("returns the fields Commit 2 will need to reset resolution on address change", () => {
    expect(resolutionInvalidationForAddressChange()).toEqual({
      resolvedJurisdictionId: null,
      resolutionStatus: "UNRESOLVED",
      resolutionSource: null,
    });
  });
});
