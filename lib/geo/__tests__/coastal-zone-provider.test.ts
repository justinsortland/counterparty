import { afterEach, describe, expect, it, vi } from "vitest";
import { parseCoastalZoneArcgisResponse, resolveCoastalZoneStatus } from "../coastal-zone-provider";
import type { CoastalZoneSourceConfig } from "../coastal-zone-source";

// Synthetic, hand-built ArcGIS-shaped response fixtures only — no live
// requests, no real coordinates, no raw provider payloads dumped anywhere.

const TEST_CONFIG: CoastalZoneSourceConfig = {
  id: "test-fixture:coastal-zone-source",
  authority: "Test Fixture Authority",
  layerName: "Test Fixture Layer",
  endpoint: "https://example.test/arcgis/rest/services/TestLayer/FeatureServer/0",
  source: "government-gis",
  reviewStatus: "HUMAN_REVIEWED",
};

const TEST_COORDINATES = { latitude: 33.9803, longitude: -118.4517 };

describe("parseCoastalZoneArcgisResponse — successful queries", () => {
  it("returns INSIDE for a non-empty features array", () => {
    expect(parseCoastalZoneArcgisResponse({ features: [{ attributes: { OBJECTID: 1 } }] })).toEqual({
      status: "INSIDE",
    });
  });

  it("returns OUTSIDE for a genuinely empty features array with no truncation signal", () => {
    expect(parseCoastalZoneArcgisResponse({ features: [] })).toEqual({ status: "OUTSIDE" });
  });

  it("returns OUTSIDE for a genuinely empty features array with exceededTransferLimit explicitly false", () => {
    expect(parseCoastalZoneArcgisResponse({ features: [], exceededTransferLimit: false })).toEqual({
      status: "OUTSIDE",
    });
  });

  it("returns INSIDE for a non-empty features array even alongside an exceededTransferLimit signal (at least one intersecting feature is still trustworthy)", () => {
    expect(
      parseCoastalZoneArcgisResponse({ features: [{ attributes: {} }], exceededTransferLimit: true })
    ).toEqual({ status: "INSIDE" });
  });
});

describe("parseCoastalZoneArcgisResponse — zero-features truncation/ambiguity — never OUTSIDE", () => {
  it("returns UNKNOWN (never OUTSIDE) for zero features with exceededTransferLimit true", () => {
    expect(parseCoastalZoneArcgisResponse({ features: [], exceededTransferLimit: true })).toEqual({
      status: "UNKNOWN",
    });
  });
});

describe("parseCoastalZoneArcgisResponse — malformed/error responses", () => {
  it("returns ERROR for a non-object root", () => {
    expect(parseCoastalZoneArcgisResponse(null)).toEqual({ status: "ERROR" });
    expect(parseCoastalZoneArcgisResponse("not an object")).toEqual({ status: "ERROR" });
  });

  it("returns ERROR for an ArcGIS error object", () => {
    expect(parseCoastalZoneArcgisResponse({ error: { code: 400, message: "Invalid geometry" } })).toEqual({
      status: "ERROR",
    });
  });

  it("returns ERROR when features is missing entirely — never OUTSIDE", () => {
    expect(parseCoastalZoneArcgisResponse({})).toEqual({ status: "ERROR" });
  });

  it("returns ERROR when features is present but not an array — never OUTSIDE", () => {
    expect(parseCoastalZoneArcgisResponse({ features: "oops" })).toEqual({ status: "ERROR" });
  });
});

describe("resolveCoastalZoneStatus — adapter behavior (mocked fetch, no live network)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns ERROR (never throws) when the network call rejects", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("simulated network failure")))
    );
    const result = await resolveCoastalZoneStatus(TEST_COORDINATES, TEST_CONFIG);
    expect(result).toEqual({ status: "ERROR" });
  });

  it("returns ERROR for a non-OK HTTP response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("", { status: 500 })))
    );
    const result = await resolveCoastalZoneStatus(TEST_COORDINATES, TEST_CONFIG);
    expect(result).toEqual({ status: "ERROR" });
  });

  it("returns ERROR for a response body that isn't valid JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("not json", { status: 200 })))
    );
    const result = await resolveCoastalZoneStatus(TEST_COORDINATES, TEST_CONFIG);
    expect(result).toEqual({ status: "ERROR" });
  });

  it("parses a successful mocked INSIDE response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ features: [{ attributes: {} }] }), { status: 200 }))
      )
    );
    const result = await resolveCoastalZoneStatus(TEST_COORDINATES, TEST_CONFIG);
    expect(result).toEqual({ status: "INSIDE" });
  });

  it("parses a successful mocked OUTSIDE (zero-feature) response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(JSON.stringify({ features: [] }), { status: 200 })))
    );
    const result = await resolveCoastalZoneStatus(TEST_COORDINATES, TEST_CONFIG);
    expect(result).toEqual({ status: "OUTSIDE" });
  });

  it("builds a point-intersection query URL — geometryType=esriGeometryPoint, inSR=4326, spatialRel=esriSpatialRelIntersects, returnGeometry=false, f=json, and never requests full polygon geometry", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ features: [] }), { status: 200 }))
    );
    vi.stubGlobal("fetch", fetchMock);
    await resolveCoastalZoneStatus(TEST_COORDINATES, TEST_CONFIG);

    const calls = fetchMock.mock.calls as unknown as [string][];
    const calledUrl = new URL(calls[0][0]);
    expect(calledUrl.origin + calledUrl.pathname).toBe(`${TEST_CONFIG.endpoint}/query`);
    expect(calledUrl.searchParams.get("geometryType")).toBe("esriGeometryPoint");
    expect(calledUrl.searchParams.get("inSR")).toBe("4326");
    expect(calledUrl.searchParams.get("spatialRel")).toBe("esriSpatialRelIntersects");
    expect(calledUrl.searchParams.get("returnGeometry")).toBe("false");
    expect(calledUrl.searchParams.get("f")).toBe("json");
    expect(JSON.parse(calledUrl.searchParams.get("geometry")!)).toEqual({
      x: TEST_COORDINATES.longitude,
      y: TEST_COORDINATES.latitude,
    });
  });

  it("never calls fetch with a plain http:// URL (always https)", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ features: [] }), { status: 200 }))
    );
    vi.stubGlobal("fetch", fetchMock);
    await resolveCoastalZoneStatus(TEST_COORDINATES, TEST_CONFIG);
    const calls = fetchMock.mock.calls as unknown as [string][];
    expect(calls[0][0].startsWith("https://")).toBe(true);
  });

  it("defaults to the real production COASTAL_ZONE_SOURCE config when none is passed", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ features: [] }), { status: 200 }))
    );
    vi.stubGlobal("fetch", fetchMock);
    await resolveCoastalZoneStatus(TEST_COORDINATES);
    const calls = fetchMock.mock.calls as unknown as [string][];
    expect(calls[0][0]).toContain("caltrans-gis.dot.ca.gov");
  });
});
