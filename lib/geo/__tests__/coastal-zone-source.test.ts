import { describe, expect, it } from "vitest";
import { COASTAL_ZONE_SOURCE } from "../coastal-zone-source";

describe("COASTAL_ZONE_SOURCE — production config", () => {
  it("is HUMAN_REVIEWED (only status that may ever produce a trusted fact)", () => {
    expect(COASTAL_ZONE_SOURCE.reviewStatus).toBe("HUMAN_REVIEWED");
  });

  it("uses the government-gis source, matching lib/geo/applicability-facts.ts's registry", () => {
    expect(COASTAL_ZONE_SOURCE.source).toBe("government-gis");
  });

  it("points at the exact confirmed Caltrans FeatureServer layer 0 endpoint", () => {
    expect(COASTAL_ZONE_SOURCE.endpoint).toBe(
      "https://caltrans-gis.dot.ca.gov/arcgis/rest/services/CHhqenvi/DEA_Coastal_Zone_Boundary/FeatureServer/0"
    );
  });

  it("names the California Coastal Commission as the authority", () => {
    expect(COASTAL_ZONE_SOURCE.authority).toBe("California Coastal Commission");
  });

  it("has a non-empty id and layerName", () => {
    expect(COASTAL_ZONE_SOURCE.id.trim().length).toBeGreaterThan(0);
    expect(COASTAL_ZONE_SOURCE.layerName.trim().length).toBeGreaterThan(0);
  });
});
