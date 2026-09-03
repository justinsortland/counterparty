import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  MARINA_DEL_REY_GEOGRAPHY,
  OTHER_STATE_GEOGRAPHY,
  FIXTURE_PROVISIONAL_MAPPING,
  FIXTURE_DUPLICATE_HUMAN_REVIEWED_MAPPING,
} from "./fixtures";
import { MARINA_DEL_REY_LA_COUNTY_MAPPING } from "../mappings";
import type { GeographyResolutionResult } from "../types";

const { mockResolveGeographyFromAddress } = vi.hoisted(() => ({
  mockResolveGeographyFromAddress: vi.fn(),
}));

vi.mock("../census-provider", () => ({
  resolveGeographyFromAddress: mockResolveGeographyFromAddress,
}));

const { resolveSubmissionJurisdiction } = await import("../resolve-submission-jurisdiction");

const CALIFORNIA_STATE_ONLY_GEOGRAPHY = {
  stateName: "California",
  countyName: "Sacramento County",
  stateFips: "06",
  countyFips: "067",
};

beforeEach(() => {
  mockResolveGeographyFromAddress.mockReset();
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
