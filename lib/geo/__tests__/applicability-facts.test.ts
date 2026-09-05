import { describe, expect, it } from "vitest";
import {
  APPLICABILITY_FACT_KEYS,
  APPLICABILITY_FACT_SOURCES,
  COASTAL_ZONE_FACT_VALUES,
  getCoastalZoneStatus,
  isApplicabilityFactKey,
  isApplicabilityFactSource,
  isApplicabilityFactValue,
  isCoastalZoneFactValue,
  isValidApplicabilityFact,
} from "../applicability-facts";

describe("APPLICABILITY_FACT_KEYS / isApplicabilityFactKey", () => {
  it("contains exactly 'coastal-zone'", () => {
    expect(APPLICABILITY_FACT_KEYS).toEqual(["coastal-zone"]);
  });

  it("accepts 'coastal-zone'", () => {
    expect(isApplicabilityFactKey("coastal-zone")).toBe(true);
  });

  it("rejects an unknown fact key", () => {
    expect(isApplicabilityFactKey("flood-zone")).toBe(false);
  });
});

describe("COASTAL_ZONE_FACT_VALUES / isCoastalZoneFactValue", () => {
  it("contains exactly INSIDE and OUTSIDE", () => {
    expect(COASTAL_ZONE_FACT_VALUES).toEqual(["INSIDE", "OUTSIDE"]);
  });

  it("accepts 'INSIDE'", () => {
    expect(isCoastalZoneFactValue("INSIDE")).toBe(true);
  });

  it("accepts 'OUTSIDE'", () => {
    expect(isCoastalZoneFactValue("OUTSIDE")).toBe(true);
  });

  it("rejects 'UNKNOWN' — never a persisted value, only a derived absence state", () => {
    expect(isCoastalZoneFactValue("UNKNOWN")).toBe(false);
  });

  it("rejects an arbitrary string", () => {
    expect(isCoastalZoneFactValue("SOMEWHERE")).toBe(false);
  });
});

describe("isApplicabilityFactValue — per-key dispatch", () => {
  it("validates 'INSIDE'/'OUTSIDE' against 'coastal-zone'", () => {
    expect(isApplicabilityFactValue("coastal-zone", "INSIDE")).toBe(true);
    expect(isApplicabilityFactValue("coastal-zone", "OUTSIDE")).toBe(true);
  });

  it("rejects 'UNKNOWN' for 'coastal-zone'", () => {
    expect(isApplicabilityFactValue("coastal-zone", "UNKNOWN")).toBe(false);
  });

  it("rejects an arbitrary value for 'coastal-zone'", () => {
    expect(isApplicabilityFactValue("coastal-zone", "MAYBE")).toBe(false);
  });
});

describe("APPLICABILITY_FACT_SOURCES / isApplicabilityFactSource", () => {
  it("contains exactly 'government-gis'", () => {
    expect(APPLICABILITY_FACT_SOURCES).toEqual(["government-gis"]);
  });

  it("accepts 'government-gis'", () => {
    expect(isApplicabilityFactSource("government-gis")).toBe(true);
  });

  it("rejects an arbitrary source", () => {
    expect(isApplicabilityFactSource("user-confirmed")).toBe(false);
  });
});

describe("isValidApplicabilityFact", () => {
  it("accepts a well-formed coastal-zone/INSIDE/government-gis row", () => {
    expect(
      isValidApplicabilityFact({ factKey: "coastal-zone", factValue: "INSIDE", source: "government-gis" })
    ).toBe(true);
  });

  it("rejects a row with an unknown factKey", () => {
    expect(
      isValidApplicabilityFact({ factKey: "flood-zone", factValue: "INSIDE", source: "government-gis" })
    ).toBe(false);
  });

  it("rejects a row whose factValue is 'UNKNOWN'", () => {
    expect(
      isValidApplicabilityFact({ factKey: "coastal-zone", factValue: "UNKNOWN", source: "government-gis" })
    ).toBe(false);
  });

  it("rejects a row with an unknown source", () => {
    expect(
      isValidApplicabilityFact({ factKey: "coastal-zone", factValue: "INSIDE", source: "user-confirmed" })
    ).toBe(false);
  });
});

describe("getCoastalZoneStatus", () => {
  it("returns UNKNOWN when there is no coastal-zone row (e.g. a brand new Submission)", () => {
    expect(getCoastalZoneStatus([])).toBe("UNKNOWN");
  });

  it("returns INSIDE for a valid INSIDE row", () => {
    expect(
      getCoastalZoneStatus([{ factKey: "coastal-zone", factValue: "INSIDE", source: "government-gis" }])
    ).toBe("INSIDE");
  });

  it("returns OUTSIDE for a valid OUTSIDE row", () => {
    expect(
      getCoastalZoneStatus([{ factKey: "coastal-zone", factValue: "OUTSIDE", source: "government-gis" }])
    ).toBe("OUTSIDE");
  });

  it("fails closed to UNKNOWN for a malformed/untrusted row rather than trusting it", () => {
    expect(
      getCoastalZoneStatus([{ factKey: "coastal-zone", factValue: "SOMETHING_ELSE", source: "government-gis" }])
    ).toBe("UNKNOWN");
  });

  it("ignores unrelated fact keys", () => {
    expect(
      getCoastalZoneStatus([{ factKey: "flood-zone", factValue: "INSIDE", source: "government-gis" }])
    ).toBe("UNKNOWN");
  });
});
