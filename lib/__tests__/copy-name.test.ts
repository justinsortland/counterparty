import { describe, expect, it } from "vitest";
import { makeUniqueFileName } from "@/lib/copy-name";

describe("makeUniqueFileName", () => {
  it("keeps a name that is not taken", () => {
    expect(makeUniqueFileName("small_pdf.pdf", [])).toBe("small_pdf.pdf");
    expect(makeUniqueFileName("small_pdf.pdf", ["other.pdf"])).toBe("small_pdf.pdf");
    expect(makeUniqueFileName("small_pdf (2).pdf", ["small_pdf.pdf"])).toBe("small_pdf (2).pdf");
  });

  it("numbers repeats before the extension", () => {
    expect(makeUniqueFileName("small_pdf.pdf", ["small_pdf.pdf"])).toBe("small_pdf (2).pdf");
    expect(makeUniqueFileName("small_pdf.pdf", ["small_pdf.pdf", "small_pdf (2).pdf"])).toBe("small_pdf (3).pdf");
  });

  it("uses the lowest free number", () => {
    expect(makeUniqueFileName("plan.pdf", ["plan.pdf", "plan (3).pdf"])).toBe("plan (2).pdf");
  });

  it("continues a name that already has a number instead of adding another", () => {
    const taken = ["small_pdf.pdf", "small_pdf (2).pdf"];
    expect(makeUniqueFileName("small_pdf (2).pdf", taken)).toBe("small_pdf (3).pdf");
    expect(makeUniqueFileName("Report (2024).pdf", ["Report (2024).pdf"])).toBe("Report (2024) (2).pdf");
    expect(makeUniqueFileName("Report (2024).pdf", ["Report (2024).pdf", "Report.pdf"])).toBe("Report (2).pdf");
  });

  it("treats names differing only in case as the same, and keeps the upload's case", () => {
    expect(makeUniqueFileName("Plan.PDF", ["plan.pdf"])).toBe("Plan (2).PDF");
  });

  it("keeps only the last extension and handles names without one", () => {
    expect(makeUniqueFileName("site.plan.v2.pdf", ["site.plan.v2.pdf"])).toBe("site.plan.v2 (2).pdf");
    expect(makeUniqueFileName("README", ["README"])).toBe("README (2)");
    expect(makeUniqueFileName(".notes", [".notes"])).toBe(".notes (2)");
  });

  it("still handles existing duplicate rows", () => {
    expect(makeUniqueFileName("small_pdf.pdf", ["small_pdf.pdf", "small_pdf.pdf"])).toBe("small_pdf (2).pdf");
  });
});
