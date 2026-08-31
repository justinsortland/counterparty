import { describe, it, expect, vi } from "vitest";
import { buildScannedPdf, OCR_FIXTURE_LINES } from "./ocr-fixtures";
import { extractPdf } from "../extract-pdf";

// A controllable hook used ONLY by the "unexpected failure inside the OCR
// pipeline" test below (see that test for why). Defaults to a no-op
// passthrough to the real implementation, so every other test in this file
// exercises the real, unmocked normalizePageText().
const { unexpectedPipelineFailure } = vi.hoisted(() => ({
  unexpectedPipelineFailure: { armed: false },
}));

vi.mock("../extract-pdf", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../extract-pdf")>();
  return {
    ...actual,
    normalizePageText: (raw: string) => {
      if (unexpectedPipelineFailure.armed) {
        throw new Error("simulated unexpected OCR-pipeline failure");
      }
      return actual.normalizePageText(raw);
    },
  };
});

const { extractPdfWithOcr } = await import("../extract-pdf-ocr");

// OCR engine output can vary slightly across tesseract.js/platform versions,
// so assertions intentionally avoid exact whole-page string equality —
// normalized (lowercased, whitespace-collapsed) substring checks catch a
// genuinely broken pipeline (wrong page count, garbled/empty output) without
// being brittle to minor recognition variance. Never asserts by printing OCR
// output to the console.
function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

describe("extractPdfWithOcr — single-page synthetic scanned fixture", () => {
  it("confirms the fixture genuinely has no PDF text layer before OCR-testing it", async () => {
    await expect(extractPdf(buildScannedPdf([OCR_FIXTURE_LINES]))).rejects.toMatchObject({
      category: "NO_TEXT_LAYER",
    });
  });

  it("recovers the expected fixture phrases with correct page/chunk structure", async () => {
    const bytes = buildScannedPdf([OCR_FIXTURE_LINES]);

    const result = await extractPdfWithOcr(bytes);

    expect(result.pages).toHaveLength(1);
    expect(result.pages[0].pageNumber).toBe(1);
    expect(result.pages[0].chunks.length).toBeGreaterThan(0);

    const pageText = normalize(result.pages[0].chunks.map((c) => c.text).join(" "));
    expect(pageText.length).toBeGreaterThan(0);
    for (const phrase of OCR_FIXTURE_LINES) {
      expect(pageText).toContain(normalize(phrase));
    }

    result.pages[0].chunks.forEach((chunk, i) => expect(chunk.index).toBe(i));
  }, 30000);

  it("is structurally deterministic across repeated runs on the same fixture (same page/chunk counts, equivalent text)", async () => {
    const bytes = buildScannedPdf([OCR_FIXTURE_LINES]);

    const first = await extractPdfWithOcr(bytes);
    const second = await extractPdfWithOcr(buildScannedPdf([OCR_FIXTURE_LINES]));

    expect(second.pages).toHaveLength(first.pages.length);
    expect(second.pages[0].chunks).toHaveLength(first.pages[0].chunks.length);
    expect(normalize(second.pages[0].chunks.map((c) => c.text).join(" "))).toBe(
      normalize(first.pages[0].chunks.map((c) => c.text).join(" "))
    );
  }, 30000);
});

describe("extractPdfWithOcr — multi-page fixture preserves page boundaries", () => {
  it("keeps each page's recovered text on its own page, in order, 1-based", async () => {
    const page1Lines = ["Permit OCR Test", "Page one content"];
    const page2Lines = ["Second page marker", "Different text entirely"];
    const bytes = buildScannedPdf([page1Lines, page2Lines]);

    const result = await extractPdfWithOcr(bytes);

    expect(result.pages.map((p) => p.pageNumber)).toEqual([1, 2]);
    expect(result.pages[0].chunks.length).toBeGreaterThan(0);
    expect(result.pages[1].chunks.length).toBeGreaterThan(0);

    const page1Text = normalize(result.pages[0].chunks.map((c) => c.text).join(" "));
    const page2Text = normalize(result.pages[1].chunks.map((c) => c.text).join(" "));

    expect(page1Text).toContain(normalize("Page one content"));
    expect(page2Text).toContain(normalize("Second page marker"));
    expect(page2Text).not.toContain(normalize("Page one content"));
    expect(page1Text).not.toContain(normalize("Second page marker"));
  }, 30000);
});

describe("extractPdfWithOcr — bounded failure categories", () => {
  it("rejects with OcrExtractionError(PARSE_FAILED) for a malformed/corrupt PDF, without crashing", async () => {
    const { OcrExtractionError } = await import("../extract-pdf-ocr");
    const malformed = new Uint8Array(Buffer.from("this is not a valid PDF file, just plain bytes", "utf-8"));

    await expect(extractPdfWithOcr(malformed)).rejects.toBeInstanceOf(OcrExtractionError);
    await expect(extractPdfWithOcr(malformed)).rejects.toMatchObject({ category: "PARSE_FAILED" });
  });

  it("never lets a raw error/message escape — only the bounded category is observable", async () => {
    const { OcrExtractionError } = await import("../extract-pdf-ocr");
    const malformed = new Uint8Array(Buffer.from("not a pdf", "utf-8"));

    try {
      await extractPdfWithOcr(malformed);
      expect.unreachable("extractPdfWithOcr should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(OcrExtractionError);
      expect((error as InstanceType<typeof OcrExtractionError>).message).toBe(
        "OCR extraction unavailable: PARSE_FAILED"
      );
    }
  });

  it("maps an unexpected/unclassified failure elsewhere in the OCR pipeline (after getDocument() already succeeded) to OCR_ENGINE_FAILED, not PARSE_FAILED", async () => {
    const { OcrExtractionError } = await import("../extract-pdf-ocr");
    const bytes = buildScannedPdf([OCR_FIXTURE_LINES]);

    unexpectedPipelineFailure.armed = true;
    try {
      await extractPdfWithOcr(bytes);
      expect.unreachable("extractPdfWithOcr should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(OcrExtractionError);
      expect((error as InstanceType<typeof OcrExtractionError>).category).toBe("OCR_ENGINE_FAILED");
    } finally {
      unexpectedPipelineFailure.armed = false;
    }
  }, 30000);
});

// Sanity check only — not a real precision/timing benchmark. Confirms the
// synthetic fixture's OCR runtime stays in the "seconds, not minutes" range
// this spike's failure criteria call for, without hardcoding a brittle exact
// bound.
describe("extractPdfWithOcr — runtime sanity", () => {
  it("completes the single-page fixture well under a minute", async () => {
    const bytes = buildScannedPdf([OCR_FIXTURE_LINES]);
    const start = Date.now();

    await extractPdfWithOcr(bytes);

    expect(Date.now() - start).toBeLessThan(30000);
  }, 30000);
});
