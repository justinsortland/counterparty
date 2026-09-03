import { describe, expect, it } from "vitest";
import {
  formatJurisdictionDisplay,
  formatResolutionSourceLabel,
  getJurisdictionSourceLink,
} from "../jurisdiction-display";

describe("formatJurisdictionDisplay — UNRESOLVED", () => {
  it("renders a safe not-resolved state with no raw id/status leakage", () => {
    const result = formatJurisdictionDisplay(null, "UNRESOLVED");
    expect(result).toEqual({ status: "UNRESOLVED" });
  });

  it("renders UNRESOLVED even if a resolvedJurisdictionId is somehow present", () => {
    const result = formatJurisdictionDisplay("us-ca", "UNRESOLVED");
    expect(result).toEqual({ status: "UNRESOLVED" });
  });
});

describe("formatJurisdictionDisplay — state-level RESOLVED", () => {
  it("us-ca resolves to a plain state display, no confirmation semantics", () => {
    const result = formatJurisdictionDisplay("us-ca", "RESOLVED");
    expect(result).toEqual({ status: "STATE_RESOLVED", displayName: "California" });
  });
});

describe("formatJurisdictionDisplay — local-candidate RESOLVED", () => {
  it("us-ca-los-angeles-county resolves to a suggested/not-yet-confirmed local candidate", () => {
    const result = formatJurisdictionDisplay("us-ca-los-angeles-county", "RESOLVED");
    expect(result.status).toBe("LOCAL_SUGGESTED");
    if (result.status === "LOCAL_SUGGESTED") {
      expect(result.jurisdictionId).toBe("us-ca-los-angeles-county");
      expect(result.displayName).toContain("Los Angeles County");
    }
  });
});

describe("formatJurisdictionDisplay — USER_CONFIRMED", () => {
  it("renders a confirmed-state display with no repeated-confirmation-control semantics in the result shape", () => {
    const result = formatJurisdictionDisplay("us-ca-los-angeles-county", "USER_CONFIRMED");
    expect(result.status).toBe("LOCAL_CONFIRMED");
    if (result.status === "LOCAL_CONFIRMED") {
      expect(result.displayName).toContain("Los Angeles County");
    }
  });
});

describe("formatJurisdictionDisplay — AMBIGUOUS", () => {
  it("renders a safe needs-confirmation state regardless of any persisted resolvedJurisdictionId", () => {
    expect(formatJurisdictionDisplay(null, "AMBIGUOUS")).toEqual({ status: "AMBIGUOUS" });
    expect(formatJurisdictionDisplay("us-ca", "AMBIGUOUS")).toEqual({ status: "AMBIGUOUS" });
  });
});

describe("formatJurisdictionDisplay — unknown/corrupt id", () => {
  it("does not display an arbitrary raw string as a trusted authority", () => {
    const result = formatJurisdictionDisplay("not-a-real-jurisdiction-id", "RESOLVED");
    expect(result).toEqual({ status: "UNKNOWN" });
  });

  it("degrades safely for a null id under RESOLVED status", () => {
    expect(formatJurisdictionDisplay(null, "RESOLVED")).toEqual({ status: "UNKNOWN" });
  });

  it("degrades safely for an unknown id under USER_CONFIRMED status", () => {
    expect(formatJurisdictionDisplay("not-a-real-jurisdiction-id", "USER_CONFIRMED")).toEqual({
      status: "UNKNOWN",
    });
  });
});

describe("formatResolutionSourceLabel — friendly presentation only", () => {
  it("maps each known ResolutionSource to a friendly label, never the raw value", () => {
    expect(formatResolutionSourceLabel("census")).toBe("Resolved from U.S. Census geography");
    expect(formatResolutionSourceLabel("census+curated-mapping")).toBe(
      "Matched to a reviewed Counterparty AHJ mapping"
    );
    expect(formatResolutionSourceLabel("user-confirmed")).toBe("Confirmed by user");
  });

  it("returns null for a null source", () => {
    expect(formatResolutionSourceLabel(null)).toBeNull();
  });

  it("returns null (never the raw string) for an unrecognized source value", () => {
    expect(formatResolutionSourceLabel("some-corrupt-value")).toBeNull();
  });
});

describe("getJurisdictionSourceLink", () => {
  it("returns the checked-in mapping's source for a known local jurisdiction id", () => {
    const link = getJurisdictionSourceLink("us-ca-los-angeles-county");
    expect(link).not.toBeNull();
    expect(link?.sourceUrl.startsWith("https://")).toBe(true);
  });

  it("returns null for a state-level id with no AHJ mapping entry", () => {
    expect(getJurisdictionSourceLink("us-ca")).toBeNull();
  });

  it("returns null for an unknown id", () => {
    expect(getJurisdictionSourceLink("not-a-real-jurisdiction-id")).toBeNull();
  });
});
