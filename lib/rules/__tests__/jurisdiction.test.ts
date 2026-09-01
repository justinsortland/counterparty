import { describe, expect, it } from "vitest";
import { isCaliforniaJurisdiction } from "../jurisdiction";

describe("isCaliforniaJurisdiction", () => {
  it("matches a clear 'City, CA' suffix", () => {
    expect(isCaliforniaJurisdiction("Sacramento, CA")).toBe(true);
  });

  it("matches a clear 'City, California' suffix", () => {
    expect(isCaliforniaJurisdiction("Sacramento, California")).toBe(true);
  });

  it("matches lowercase 'city, ca'", () => {
    expect(isCaliforniaJurisdiction("sacramento, ca")).toBe(true);
  });

  it("matches with trailing whitespace after the suffix", () => {
    expect(isCaliforniaJurisdiction("Sacramento, CA   ")).toBe(true);
  });

  it("matches mixed-case 'City, CALIFORNIA'", () => {
    expect(isCaliforniaJurisdiction("Sacramento, CALIFORNIA")).toBe(true);
  });

  it("does not match a non-California state", () => {
    expect(isCaliforniaJurisdiction("Austin, TX")).toBe(false);
  });

  it("does not match free text that merely contains 'California' mid-string (not a suffix)", () => {
    expect(isCaliforniaJurisdiction("California City, NV")).toBe(false);
  });

  it("does not match 'California' with no leading comma", () => {
    expect(isCaliforniaJurisdiction("Somewhere California")).toBe(false);
  });

  it("does not match a blank jurisdiction string", () => {
    expect(isCaliforniaJurisdiction("")).toBe(false);
  });

  it("does not match a whitespace-only jurisdiction string", () => {
    expect(isCaliforniaJurisdiction("   ")).toBe(false);
  });
});
