import { describe, it, expect } from "vitest";
import { formatReviewProfileLabel } from "../format-review-provenance";

describe("formatReviewProfileLabel", () => {
  it("formats as '<id> (<version>)' when both are present", () => {
    expect(formatReviewProfileLabel("building-adu", "v1")).toBe("building-adu (v1)");
  });

  it("returns 'Not recorded' when both are null (historical pre-migration review)", () => {
    expect(formatReviewProfileLabel(null, null)).toBe("Not recorded");
  });

  it("fails soft to 'Not recorded' when only reviewProfileId is present (defensive, not an expected real path)", () => {
    expect(formatReviewProfileLabel("building-adu", null)).toBe("Not recorded");
  });

  it("fails soft to 'Not recorded' when only reviewProfileVersion is present (defensive, not an expected real path)", () => {
    expect(formatReviewProfileLabel(null, "v1")).toBe("Not recorded");
  });
});
