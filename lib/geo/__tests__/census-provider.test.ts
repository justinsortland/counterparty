import { afterEach, describe, expect, it, vi } from "vitest";
import { parseCensusGeocoderResponse, resolveGeographyFromAddress } from "../census-provider";

// All fixtures below are hand-built, synthetic objects shaped like the real
// documented Census Geocoder onelineaddress response format — no live
// requests, no real addresses (a public-park-style placeholder label is
// used where a value is needed), no raw provider payloads dumped anywhere.

function matchedResponse(geographies: Record<string, unknown>, coordinates?: unknown) {
  return {
    result: {
      addressMatches: [
        {
          matchedAddress: "TEST FIXTURE ADDRESS, PLACEHOLDER, ST 00000",
          geographies,
          ...(coordinates !== undefined ? { coordinates } : {}),
        },
      ],
    },
  };
}

const VALID_GEOGRAPHIES = {
  States: [{ NAME: "California", STATE: "TEST-CA" }],
  Counties: [{ NAME: "Los Angeles County", COUNTY: "TEST-COUNTY" }],
};

describe("parseCensusGeocoderResponse — successful matches", () => {
  it("parses a matched response with state, county, and an incorporated place", () => {
    const raw = matchedResponse({
      States: [{ NAME: "California", STATE: "TEST-CA" }],
      Counties: [{ NAME: "Los Angeles County", COUNTY: "TEST-COUNTY" }],
      "Incorporated Places": [{ NAME: "Santa Monica city", PLACE: "TEST-PLACE" }],
    });

    const result = parseCensusGeocoderResponse(raw);
    expect(result).toEqual({
      status: "MATCHED",
      geography: {
        stateName: "California",
        countyName: "Los Angeles County",
        stateFips: "TEST-CA",
        countyFips: "TEST-COUNTY",
        incorporatedPlaceName: "Santa Monica city",
        incorporatedPlaceFips: "TEST-PLACE",
        censusDesignatedPlaceName: undefined,
        censusDesignatedPlaceFips: undefined,
      },
    });
  });

  it("parses a matched response for an unincorporated CDP (no 'Incorporated Places' key at all)", () => {
    const raw = matchedResponse({
      States: [{ NAME: "California", STATE: "TEST-CA" }],
      Counties: [{ NAME: "Los Angeles County", COUNTY: "TEST-COUNTY" }],
      "Census Designated Places": [{ NAME: "Marina del Rey CDP", PLACE: "TEST-CDP" }],
      // "Incorporated Places" key intentionally absent — the real confirmed
      // structural signal for genuinely unincorporated territory.
    });

    const result = parseCensusGeocoderResponse(raw);
    expect(result.status).toBe("MATCHED");
    if (result.status === "MATCHED") {
      expect(result.geography.incorporatedPlaceName).toBeUndefined();
      expect(result.geography.censusDesignatedPlaceName).toBe("Marina del Rey CDP");
    }
  });
});

describe("parseCensusGeocoderResponse — no match", () => {
  it("returns NO_MATCH for an empty addressMatches array", () => {
    const raw = { result: { addressMatches: [] } };
    expect(parseCensusGeocoderResponse(raw)).toEqual({ status: "NO_MATCH" });
  });
});

describe("parseCensusGeocoderResponse — malformed/error responses", () => {
  it("returns ERROR for a non-object root", () => {
    expect(parseCensusGeocoderResponse(null)).toEqual({ status: "ERROR" });
    expect(parseCensusGeocoderResponse("not an object")).toEqual({ status: "ERROR" });
  });

  it("returns ERROR when result is missing", () => {
    expect(parseCensusGeocoderResponse({})).toEqual({ status: "ERROR" });
  });

  it("returns ERROR when addressMatches is not an array", () => {
    expect(parseCensusGeocoderResponse({ result: { addressMatches: "oops" } })).toEqual({ status: "ERROR" });
  });

  it("returns ERROR when geographies is missing on the first match", () => {
    const raw = { result: { addressMatches: [{ matchedAddress: "x" }] } };
    expect(parseCensusGeocoderResponse(raw)).toEqual({ status: "ERROR" });
  });

  it("returns ERROR when state is missing", () => {
    const raw = matchedResponse({
      Counties: [{ NAME: "Los Angeles County", COUNTY: "TEST-COUNTY" }],
    });
    expect(parseCensusGeocoderResponse(raw)).toEqual({ status: "ERROR" });
  });

  it("returns ERROR when county is missing", () => {
    const raw = matchedResponse({
      States: [{ NAME: "California", STATE: "TEST-CA" }],
    });
    expect(parseCensusGeocoderResponse(raw)).toEqual({ status: "ERROR" });
  });

  it("returns ERROR when the States array is present but empty", () => {
    const raw = matchedResponse({
      States: [],
      Counties: [{ NAME: "Los Angeles County", COUNTY: "TEST-COUNTY" }],
    });
    expect(parseCensusGeocoderResponse(raw)).toEqual({ status: "ERROR" });
  });

  it("returns ERROR when the state NAME is present but the STATE FIPS component is missing", () => {
    const raw = matchedResponse({
      States: [{ NAME: "California" }],
      Counties: [{ NAME: "Los Angeles County", COUNTY: "TEST-COUNTY" }],
    });
    expect(parseCensusGeocoderResponse(raw)).toEqual({ status: "ERROR" });
  });

  it("returns ERROR when the county NAME is present but the COUNTY FIPS component is missing", () => {
    const raw = matchedResponse({
      States: [{ NAME: "California", STATE: "TEST-CA" }],
      Counties: [{ NAME: "Los Angeles County" }],
    });
    expect(parseCensusGeocoderResponse(raw)).toEqual({ status: "ERROR" });
  });
});

describe("parseCensusGeocoderResponse — coordinates (Coastal Zone gating commit)", () => {
  it("parses valid, in-range coordinates", () => {
    const raw = matchedResponse(VALID_GEOGRAPHIES, { x: -118.4517, y: 33.9803 });
    const result = parseCensusGeocoderResponse(raw);
    expect(result.status).toBe("MATCHED");
    if (result.status === "MATCHED") {
      expect(result.geography.coordinates).toEqual({ latitude: 33.9803, longitude: -118.4517 });
    }
  });

  it("leaves coordinates undefined when the field is missing entirely", () => {
    const raw = matchedResponse(VALID_GEOGRAPHIES);
    const result = parseCensusGeocoderResponse(raw);
    expect(result.status).toBe("MATCHED");
    if (result.status === "MATCHED") {
      expect(result.geography.coordinates).toBeUndefined();
    }
  });

  it("leaves coordinates undefined for a malformed (non-object) coordinates field", () => {
    const raw = matchedResponse(VALID_GEOGRAPHIES, "not an object");
    const result = parseCensusGeocoderResponse(raw);
    expect(result.status).toBe("MATCHED");
    if (result.status === "MATCHED") {
      expect(result.geography.coordinates).toBeUndefined();
    }
  });

  it("leaves coordinates undefined when x/y are missing or non-numeric", () => {
    const raw = matchedResponse(VALID_GEOGRAPHIES, { x: "not a number", y: 33.9803 });
    const result = parseCensusGeocoderResponse(raw);
    expect(result.status).toBe("MATCHED");
    if (result.status === "MATCHED") {
      expect(result.geography.coordinates).toBeUndefined();
    }
  });

  it("leaves coordinates undefined for non-finite x/y", () => {
    const raw = matchedResponse(VALID_GEOGRAPHIES, { x: Number.POSITIVE_INFINITY, y: 33.9803 });
    const result = parseCensusGeocoderResponse(raw);
    expect(result.status).toBe("MATCHED");
    if (result.status === "MATCHED") {
      expect(result.geography.coordinates).toBeUndefined();
    }
  });

  it("leaves coordinates undefined for an out-of-range latitude", () => {
    const raw = matchedResponse(VALID_GEOGRAPHIES, { x: -118.4517, y: 95 });
    const result = parseCensusGeocoderResponse(raw);
    expect(result.status).toBe("MATCHED");
    if (result.status === "MATCHED") {
      expect(result.geography.coordinates).toBeUndefined();
    }
  });

  it("leaves coordinates undefined for an out-of-range longitude", () => {
    const raw = matchedResponse(VALID_GEOGRAPHIES, { x: -200, y: 33.9803 });
    const result = parseCensusGeocoderResponse(raw);
    expect(result.status).toBe("MATCHED");
    if (result.status === "MATCHED") {
      expect(result.geography.coordinates).toBeUndefined();
    }
  });

  it("does not affect required-field (stateName/countyName/stateFips/countyFips) behavior when coordinates are missing", () => {
    const raw = matchedResponse(VALID_GEOGRAPHIES);
    const result = parseCensusGeocoderResponse(raw);
    expect(result.status).toBe("MATCHED");
    if (result.status === "MATCHED") {
      expect(result.geography.stateName).toBe("California");
      expect(result.geography.countyName).toBe("Los Angeles County");
      expect(result.geography.stateFips).toBe("TEST-CA");
      expect(result.geography.countyFips).toBe("TEST-COUNTY");
    }
  });
});

describe("resolveGeographyFromAddress — adapter behavior (mocked fetch, no live network)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns ERROR (never throws) when the network call rejects", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("simulated network failure")))
    );
    const result = await resolveGeographyFromAddress("TEST FIXTURE ADDRESS — not a real address");
    expect(result).toEqual({ status: "ERROR" });
  });

  it("returns ERROR for a non-OK HTTP response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("", { status: 500 })))
    );
    const result = await resolveGeographyFromAddress("TEST FIXTURE ADDRESS — not a real address");
    expect(result).toEqual({ status: "ERROR" });
  });

  it("returns ERROR for a response body that isn't valid JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("not json", { status: 200 })))
    );
    const result = await resolveGeographyFromAddress("TEST FIXTURE ADDRESS — not a real address");
    expect(result).toEqual({ status: "ERROR" });
  });

  it("parses a successful mocked response through the same MATCHED path", async () => {
    const body = matchedResponse({
      States: [{ NAME: "California", STATE: "TEST-CA" }],
      Counties: [{ NAME: "Los Angeles County", COUNTY: "TEST-COUNTY" }],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status: 200 })))
    );
    const result = await resolveGeographyFromAddress("TEST FIXTURE ADDRESS — not a real address");
    expect(result.status).toBe("MATCHED");
  });

  it("never calls fetch with a plain http:// URL (always https)", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ result: { addressMatches: [] } }), { status: 200 }))
    );
    vi.stubGlobal("fetch", fetchMock);
    await resolveGeographyFromAddress("TEST FIXTURE ADDRESS — not a real address");
    const calls = fetchMock.mock.calls as unknown as [string][];
    const calledUrl = calls[0][0];
    expect(calledUrl.startsWith("https://")).toBe(true);
  });
});

describe("parseCensusGeocoderResponse — privacy", () => {
  it("never includes a raw request URL or address field in the parsed result", () => {
    const raw = matchedResponse({
      States: [{ NAME: "California", STATE: "TEST-CA" }],
      Counties: [{ NAME: "Los Angeles County", COUNTY: "TEST-COUNTY" }],
    });
    const result = parseCensusGeocoderResponse(raw);
    expect(JSON.stringify(result)).not.toContain("PLACEHOLDER ADDRESS");
    expect(JSON.stringify(result)).not.toMatch(/https?:\/\//);
  });
});
