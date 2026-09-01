import { describe, expect, it } from "vitest";
import { ALLOWED_SOURCE_URL_DOMAINS, isAllowedSourceUrl } from "../source-url";

describe("ALLOWED_SOURCE_URL_DOMAINS", () => {
  it("is scoped to just the official leginfo domain for this pack", () => {
    expect(ALLOWED_SOURCE_URL_DOMAINS).toEqual(["leginfo.legislature.ca.gov"]);
  });
});

describe("isAllowedSourceUrl", () => {
  it("accepts a valid official HTTPS URL", () => {
    expect(
      isAllowedSourceUrl(
        "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66314."
      )
    ).toBe(true);
  });

  it("rejects a non-https (http://) URL on the official domain", () => {
    expect(
      isAllowedSourceUrl(
        "http://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66314."
      )
    ).toBe(false);
  });

  it("rejects an unrelated domain", () => {
    expect(isAllowedSourceUrl("https://example.com/some-statute")).toBe(false);
  });

  it("rejects a malformed URL", () => {
    expect(isAllowedSourceUrl("not-a-url")).toBe(false);
  });

  it("rejects an empty string", () => {
    expect(isAllowedSourceUrl("")).toBe(false);
  });

  it("supports a custom allowlist (structured for future domains like hcd.ca.gov)", () => {
    expect(isAllowedSourceUrl("https://hcd.ca.gov/some-guidance", ["hcd.ca.gov"])).toBe(true);
    expect(isAllowedSourceUrl("https://hcd.ca.gov/some-guidance")).toBe(false);
  });
});
