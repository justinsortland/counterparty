import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  MARINA_DEL_REY_GEOGRAPHY,
  OTHER_STATE_GEOGRAPHY,
  FIXTURE_PROVISIONAL_MAPPING,
  FIXTURE_DUPLICATE_HUMAN_REVIEWED_MAPPING,
} from "./fixtures";
import { MARINA_DEL_REY_LA_COUNTY_MAPPING } from "../mappings";
import type { GeographyResolutionResult } from "../types";
import type { CoastalZoneSourceConfig } from "../coastal-zone-source";

const { mockResolveGeographyFromAddress, mockResolveCoastalZoneStatus } = vi.hoisted(() => ({
  mockResolveGeographyFromAddress: vi.fn(),
  mockResolveCoastalZoneStatus: vi.fn(),
}));

vi.mock("../census-provider", () => ({
  resolveGeographyFromAddress: mockResolveGeographyFromAddress,
}));

vi.mock("../coastal-zone-provider", () => ({
  resolveCoastalZoneStatus: mockResolveCoastalZoneStatus,
}));

const { resolveSubmissionJurisdiction } = await import("../resolve-submission-jurisdiction");

const TEST_COASTAL_SOURCE: CoastalZoneSourceConfig = {
  id: "test-fixture:coastal-zone-source",
  authority: "Test Fixture Authority",
  layerName: "Test Fixture Layer",
  endpoint: "https://example.test/arcgis/rest/services/TestLayer/FeatureServer/0",
  source: "government-gis",
  reviewStatus: "HUMAN_REVIEWED",
};

const PROVISIONAL_COASTAL_SOURCE: CoastalZoneSourceConfig = {
  ...TEST_COASTAL_SOURCE,
  reviewStatus: "PROVISIONAL",
};

const MARINA_DEL_REY_GEOGRAPHY_WITH_COORDINATES = {
  ...MARINA_DEL_REY_GEOGRAPHY,
  coordinates: { latitude: 33.9803, longitude: -118.4517 },
};

const CALIFORNIA_STATE_ONLY_GEOGRAPHY = {
  stateName: "California",
  countyName: "Sacramento County",
  stateFips: "06",
  countyFips: "067",
};

beforeEach(() => {
  mockResolveGeographyFromAddress.mockReset();
  mockResolveCoastalZoneStatus.mockReset();
});

function matched(geography: object): GeographyResolutionResult {
  return { status: "MATCHED", geography } as GeographyResolutionResult;
}

describe("resolveSubmissionJurisdiction — successful California state-only resolution", () => {
  it("resolves to us-ca / RESOLVED / 'census' when Census matches CA but no HUMAN_REVIEWED local mapping matches", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue(matched(CALIFORNIA_STATE_ONLY_GEOGRAPHY));

    const outcome = await resolveSubmissionJurisdiction("123 Example St, Sacramento, CA");

    expect(outcome).toEqual({
      resolvedJurisdictionId: "us-ca",
      resolutionStatus: "RESOLVED",
      resolutionSource: "census",
    });
  });
});

describe("resolveSubmissionJurisdiction — successful Marina del Rey local resolution", () => {
  it("resolves to us-ca-los-angeles-county / RESOLVED / 'census+curated-mapping' — never USER_CONFIRMED", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue(matched(MARINA_DEL_REY_GEOGRAPHY));

    const outcome = await resolveSubmissionJurisdiction("Burton Chace Park, Marina del Rey, CA");

    expect(outcome).toEqual({
      resolvedJurisdictionId: "us-ca-los-angeles-county",
      resolutionStatus: "RESOLVED",
      resolutionSource: "census+curated-mapping",
    });
  });
});

describe("resolveSubmissionJurisdiction — Census NO_MATCH", () => {
  it("returns UNRESOLVED with all nulls", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue({ status: "NO_MATCH" });

    const outcome = await resolveSubmissionJurisdiction("not a real address");

    expect(outcome).toEqual({
      resolvedJurisdictionId: null,
      resolutionStatus: "UNRESOLVED",
      resolutionSource: null,
    });
  });
});

describe("resolveSubmissionJurisdiction — Census ERROR", () => {
  it("returns UNRESOLVED with all nulls, never throws", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue({ status: "ERROR" });

    await expect(resolveSubmissionJurisdiction("123 Example St")).resolves.toEqual({
      resolvedJurisdictionId: null,
      resolutionStatus: "UNRESOLVED",
      resolutionSource: null,
    });
  });
});

describe("resolveSubmissionJurisdiction — no local mapping, state known", () => {
  it("is a successful state-level resolution, not a failure", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue(matched(CALIFORNIA_STATE_ONLY_GEOGRAPHY));

    const outcome = await resolveSubmissionJurisdiction("some other CA address");

    expect(outcome.resolutionStatus).toBe("RESOLVED");
    expect(outcome.resolvedJurisdictionId).toBe("us-ca");
  });
});

describe("resolveSubmissionJurisdiction — no local mapping, state unknown", () => {
  it("returns UNRESOLVED (no state, no local mapping)", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue(matched(OTHER_STATE_GEOGRAPHY));

    const outcome = await resolveSubmissionJurisdiction("123 Example St, Austin, TX");

    expect(outcome).toEqual({
      resolvedJurisdictionId: null,
      resolutionStatus: "UNRESOLVED",
      resolutionSource: null,
    });
  });
});

describe("resolveSubmissionJurisdiction — PROVISIONAL-only mapping match", () => {
  it("does not treat a PROVISIONAL mapping as trusted local resolution — falls back to state-level RESOLVED", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue(matched(MARINA_DEL_REY_GEOGRAPHY));

    const outcome = await resolveSubmissionJurisdiction("Burton Chace Park, Marina del Rey, CA", [
      FIXTURE_PROVISIONAL_MAPPING,
    ]);

    expect(outcome).toEqual({
      resolvedJurisdictionId: "us-ca",
      resolutionStatus: "RESOLVED",
      resolutionSource: "census",
    });
  });
});

describe("resolveSubmissionJurisdiction — ambiguous local mapping", () => {
  it("resolves to the state jurisdiction with AMBIGUOUS status and 'census+curated-mapping' source when two HUMAN_REVIEWED mappings match", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue(matched(MARINA_DEL_REY_GEOGRAPHY));

    const outcome = await resolveSubmissionJurisdiction("Burton Chace Park, Marina del Rey, CA", [
      MARINA_DEL_REY_LA_COUNTY_MAPPING,
      FIXTURE_DUPLICATE_HUMAN_REVIEWED_MAPPING,
    ]);

    expect(outcome).toEqual({
      resolvedJurisdictionId: "us-ca",
      resolutionStatus: "AMBIGUOUS",
      resolutionSource: "census+curated-mapping",
    });
  });

  it("does not choose either candidate local jurisdiction arbitrarily", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue(matched(MARINA_DEL_REY_GEOGRAPHY));

    const outcome = await resolveSubmissionJurisdiction("Burton Chace Park, Marina del Rey, CA", [
      MARINA_DEL_REY_LA_COUNTY_MAPPING,
      FIXTURE_DUPLICATE_HUMAN_REVIEWED_MAPPING,
    ]);

    expect(outcome.resolvedJurisdictionId).not.toBe("us-ca-los-angeles-county");
  });
});

// ---------------------------------------------------------------------------
// Coastal Zone applicability-fact resolution (Coastal Zone gating commit).
// ---------------------------------------------------------------------------

describe("resolveSubmissionJurisdiction — coastal-zone fact, trusted HUMAN_REVIEWED source", () => {
  it("attaches an INSIDE coastalZoneFact when coordinates are present and the GIS provider returns INSIDE", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue(matched(MARINA_DEL_REY_GEOGRAPHY_WITH_COORDINATES));
    mockResolveCoastalZoneStatus.mockResolvedValue({ status: "INSIDE" });

    const outcome = await resolveSubmissionJurisdiction(
      "Burton Chace Park, Marina del Rey, CA",
      undefined,
      TEST_COASTAL_SOURCE
    );

    expect(outcome.coastalZoneFact).toEqual({ factValue: "INSIDE", source: "government-gis" });
    expect(mockResolveCoastalZoneStatus).toHaveBeenCalledWith(
      MARINA_DEL_REY_GEOGRAPHY_WITH_COORDINATES.coordinates,
      TEST_COASTAL_SOURCE
    );
  });

  it("attaches an OUTSIDE coastalZoneFact when the GIS provider returns OUTSIDE", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue(matched(MARINA_DEL_REY_GEOGRAPHY_WITH_COORDINATES));
    mockResolveCoastalZoneStatus.mockResolvedValue({ status: "OUTSIDE" });

    const outcome = await resolveSubmissionJurisdiction(
      "Burton Chace Park, Marina del Rey, CA",
      undefined,
      TEST_COASTAL_SOURCE
    );

    expect(outcome.coastalZoneFact).toEqual({ factValue: "OUTSIDE", source: "government-gis" });
  });

  it("attaches no coastalZoneFact when the GIS provider returns UNKNOWN", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue(matched(MARINA_DEL_REY_GEOGRAPHY_WITH_COORDINATES));
    mockResolveCoastalZoneStatus.mockResolvedValue({ status: "UNKNOWN" });

    const outcome = await resolveSubmissionJurisdiction(
      "Burton Chace Park, Marina del Rey, CA",
      undefined,
      TEST_COASTAL_SOURCE
    );

    expect(outcome.coastalZoneFact).toBeUndefined();
  });

  it("attaches no coastalZoneFact when the GIS provider returns ERROR (e.g. timeout)", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue(matched(MARINA_DEL_REY_GEOGRAPHY_WITH_COORDINATES));
    mockResolveCoastalZoneStatus.mockResolvedValue({ status: "ERROR" });

    const outcome = await resolveSubmissionJurisdiction(
      "Burton Chace Park, Marina del Rey, CA",
      undefined,
      TEST_COASTAL_SOURCE
    );

    expect(outcome.coastalZoneFact).toBeUndefined();
  });

  it("attaches the coastalZoneFact regardless of AHJ resolution branch (state-only RESOLVED case)", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue(
      matched({
        stateName: "California",
        countyName: "Sacramento County",
        stateFips: "06",
        countyFips: "067",
        coordinates: { latitude: 38.5, longitude: -121.5 },
      })
    );
    mockResolveCoastalZoneStatus.mockResolvedValue({ status: "OUTSIDE" });

    const outcome = await resolveSubmissionJurisdiction(
      "123 Example St, Sacramento, CA",
      undefined,
      TEST_COASTAL_SOURCE
    );

    expect(outcome.resolutionStatus).toBe("RESOLVED");
    expect(outcome.coastalZoneFact).toEqual({ factValue: "OUTSIDE", source: "government-gis" });
  });
});

describe("resolveSubmissionJurisdiction — coastal-zone fact, no usable coordinates", () => {
  it("never calls the GIS provider and attaches no coastalZoneFact when Census returns no coordinates", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue(matched(MARINA_DEL_REY_GEOGRAPHY));

    const outcome = await resolveSubmissionJurisdiction(
      "Burton Chace Park, Marina del Rey, CA",
      undefined,
      TEST_COASTAL_SOURCE
    );

    expect(mockResolveCoastalZoneStatus).not.toHaveBeenCalled();
    expect(outcome.coastalZoneFact).toBeUndefined();
  });

  it("attaches no coastalZoneFact when Census returns NO_MATCH", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue({ status: "NO_MATCH" });

    const outcome = await resolveSubmissionJurisdiction("not a real address", undefined, TEST_COASTAL_SOURCE);

    expect(mockResolveCoastalZoneStatus).not.toHaveBeenCalled();
    expect(outcome.coastalZoneFact).toBeUndefined();
  });
});

describe("resolveSubmissionJurisdiction — coastal-zone provider-source trust gate", () => {
  it("never calls the GIS provider, and attaches no coastalZoneFact, when the configured source is PROVISIONAL — even though coordinates are present", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue(matched(MARINA_DEL_REY_GEOGRAPHY_WITH_COORDINATES));
    // Would return INSIDE if it were ever (incorrectly) called.
    mockResolveCoastalZoneStatus.mockResolvedValue({ status: "INSIDE" });

    const outcome = await resolveSubmissionJurisdiction(
      "Burton Chace Park, Marina del Rey, CA",
      undefined,
      PROVISIONAL_COASTAL_SOURCE
    );

    expect(mockResolveCoastalZoneStatus).not.toHaveBeenCalled();
    expect(outcome.coastalZoneFact).toBeUndefined();
  });

  it("does not change AHJ/state resolution behavior when the coastal-zone source is PROVISIONAL", async () => {
    mockResolveGeographyFromAddress.mockResolvedValue(matched(MARINA_DEL_REY_GEOGRAPHY_WITH_COORDINATES));

    const outcome = await resolveSubmissionJurisdiction(
      "Burton Chace Park, Marina del Rey, CA",
      undefined,
      PROVISIONAL_COASTAL_SOURCE
    );

    expect(outcome.resolvedJurisdictionId).toBe("us-ca-los-angeles-county");
    expect(outcome.resolutionStatus).toBe("RESOLVED");
    expect(outcome.resolutionSource).toBe("census+curated-mapping");
  });
});
