import { describe, expect, it } from "vitest";
import { isAllowedAhjSourceUrl } from "../source-url";

describe("isAllowedAhjSourceUrl", () => {
  it("allows the exact base domain over HTTPS", () => {
    expect(isAllowedAhjSourceUrl("https://lacounty.gov/")).toBe(true);
  });

  it("allows a real subdomain used by the Marina del Rey mapping's citations", () => {
    expect(isAllowedAhjSourceUrl("https://planning.lacounty.gov/faqs/")).toBe(true);
    expect(isAllowedAhjSourceUrl("https://permits.lacounty.gov/permits/building-and-safety/")).toBe(true);
    expect(
      isAllowedAhjSourceUrl(
        "https://file.lacounty.gov/SDSInter/lac/1195189_UAAnnualReport-MarinadelReyFY23-24.pdf"
      )
    ).toBe(true);
  });

  it("rejects HTTP (non-HTTPS)", () => {
    expect(isAllowedAhjSourceUrl("http://lacounty.gov/")).toBe(false);
  });

  it("rejects an unrelated domain", () => {
    expect(isAllowedAhjSourceUrl("https://example.com/")).toBe(false);
  });

  it("rejects a lookalike domain that merely ends similarly", () => {
    expect(isAllowedAhjSourceUrl("https://notlacounty.gov/")).toBe(false);
  });

  it("rejects a malformed URL", () => {
    expect(isAllowedAhjSourceUrl("not-a-url")).toBe(false);
  });
});
