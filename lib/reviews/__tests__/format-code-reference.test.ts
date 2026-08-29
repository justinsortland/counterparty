import { describe, it, expect } from "vitest";
import { formatCodeReferenceLabel } from "../format-code-reference";

describe("formatCodeReferenceLabel", () => {
  it("returns the 'Suggested code reference' label paired with the raw value when present", () => {
    expect(formatCodeReferenceLabel("CBC Section 1030.2")).toEqual({
      label: "Suggested code reference",
      value: "CBC Section 1030.2",
    });
  });

  it("returns null when codeReference is null (nothing should render)", () => {
    expect(formatCodeReferenceLabel(null)).toBeNull();
  });

  it("does not alter or validate the raw codeReference text", () => {
    const raw = "  Some unusual / free-form reference  ";
    expect(formatCodeReferenceLabel(raw)).toEqual({
      label: "Suggested code reference",
      value: raw,
    });
  });
});
