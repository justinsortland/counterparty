import { describe, it, expect, vi } from "vitest";
import { buildTextPdf, buildMalformedPdf } from "./pdf-fixtures";
import { buildScannedPdf, OCR_FIXTURE_LINES } from "./ocr-fixtures";
import { extractPdf, chunkPageText, normalizePageText, PdfExtractionError } from "../extract-pdf";

describe("extractPdf — multi-page text extraction", () => {
  it("extracts each page's text with correct 1-based page numbers, in order", async () => {
    const bytes = buildTextPdf(["First page content.", "Second page content.", "Third page content."]);

    const result = await extractPdf(bytes);

    expect(result.pages.map((p) => p.pageNumber)).toEqual([1, 2, 3]);
    expect(result.pages[0].chunks[0].text).toBe("First page content.");
    expect(result.pages[1].chunks[0].text).toBe("Second page content.");
    expect(result.pages[2].chunks[0].text).toBe("Third page content.");
  });

  it("is deterministic — repeated extraction of the same input produces byte-identical structure", async () => {
    // Two independent Uint8Arrays built from the same input text, rather
    // than reusing one buffer across two extractPdf() calls: pdfjs-dist's
    // Node/legacy build transfers (detaches) the input ArrayBuffer to its
    // internal fake worker on each getDocument() call, so passing the same
    // buffer object into a second call throws — an artifact of the parser's
    // Node worker plumbing, not of extractPdf()'s own determinism. Real
    // production callers (ensure-artifact-extraction.ts) only ever call
    // extractPdf() once per freshly downloaded buffer, so this never arises
    // there.
    const pageText = "Repeatable content for the determinism check.";

    const first = await extractPdf(buildTextPdf([pageText]));
    const second = await extractPdf(buildTextPdf([pageText]));

    expect(second).toEqual(first);
  });

  it("keeps a short page as exactly one chunk (no unnecessary splitting)", async () => {
    const bytes = buildTextPdf(["A short page."]);

    const result = await extractPdf(bytes);

    expect(result.pages[0].chunks).toHaveLength(1);
    expect(result.pages[0].chunks[0]).toEqual({ index: 0, text: "A short page." });
  });

  it("splits a sufficiently long page into multiple chunks, reproducing the original text", async () => {
    const longText = Array.from({ length: 60 }, (_, i) => `paragraph-word-${i}`).join(" ");
    expect(longText.length).toBeGreaterThan(800);
    const bytes = buildTextPdf([longText]);

    const result = await extractPdf(bytes);

    expect(result.pages[0].chunks.length).toBeGreaterThan(1);
    const rejoined = result.pages[0].chunks.map((c) => c.text).join(" ");
    expect(rejoined).toBe(longText);
    for (const chunk of result.pages[0].chunks) {
      expect(chunk.text).toBe(chunk.text.trim());
    }
  });

  it("rejects with PdfExtractionError(NO_TEXT_LAYER) for a PDF with no extractable text", async () => {
    await expect(extractPdf(buildTextPdf([""]))).rejects.toBeInstanceOf(PdfExtractionError);
    await expect(extractPdf(buildTextPdf([""]))).rejects.toMatchObject({ category: "NO_TEXT_LAYER" });
  });

  it("rejects with PdfExtractionError(NO_TEXT_LAYER) for the OCR spike's synthetic scanned-image fixture (proves it genuinely lacks a text layer)", async () => {
    // Two independently built byte arrays, not one reused across both
    // extractPdf() calls — see the determinism test above's comment on why
    // pdfjs-dist's Node build detaches the input buffer per getDocument()
    // call.
    await expect(extractPdf(buildScannedPdf([OCR_FIXTURE_LINES]))).rejects.toBeInstanceOf(
      PdfExtractionError
    );
    await expect(extractPdf(buildScannedPdf([OCR_FIXTURE_LINES]))).rejects.toMatchObject({
      category: "NO_TEXT_LAYER",
    });
  });

  it("rejects with PdfExtractionError(PARSE_FAILED) for a malformed/corrupt PDF, without crashing", async () => {
    await expect(extractPdf(buildMalformedPdf())).rejects.toBeInstanceOf(PdfExtractionError);
    await expect(extractPdf(buildMalformedPdf())).rejects.toMatchObject({ category: "PARSE_FAILED" });
  });

  it("never lets a raw error/message escape — only the bounded category is observable", async () => {
    const bytes = buildMalformedPdf();

    try {
      await extractPdf(bytes);
      expect.unreachable("extractPdf should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(PdfExtractionError);
      expect((error as PdfExtractionError).category).toBe("PARSE_FAILED");
      expect((error as PdfExtractionError).message).toBe("PDF extraction unavailable: PARSE_FAILED");
    }
  });
});

describe("extractPdf — password/encryption detection", () => {
  it("rejects with PdfExtractionError(ENCRYPTED_OR_PASSWORD_PROTECTED) when the parser reports a password requirement", async () => {
    vi.resetModules();
    vi.doMock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
      getDocument: () => ({
        promise: Promise.reject(
          Object.assign(new Error("No password given"), { name: "PasswordException" })
        ),
      }),
    }));

    const mocked = await import("../extract-pdf");

    // getDocument itself is mocked to always reject, so no real pdfjs-dist
    // parsing (and thus no buffer-transfer concern) happens here — a fresh
    // empty Uint8Array per call is just defensive hygiene.
    await expect(mocked.extractPdf(new Uint8Array())).rejects.toBeInstanceOf(mocked.PdfExtractionError);
    await expect(mocked.extractPdf(new Uint8Array())).rejects.toMatchObject({
      category: "ENCRYPTED_OR_PASSWORD_PROTECTED",
    });

    vi.doUnmock("pdfjs-dist/legacy/build/pdf.mjs");
    vi.resetModules();
  });
});

describe("chunkPageText — deterministic boundaries", () => {
  it("returns no chunks for empty text", () => {
    expect(chunkPageText("")).toEqual([]);
  });

  it("returns a single chunk for text at or under the target size (800 chars)", () => {
    const text = "x".repeat(800);
    expect(chunkPageText(text)).toEqual([{ index: 0, text }]);
  });

  it("hard-splits at the 800-char boundary when no whitespace falls within the 100-char lookback window", () => {
    // 90 'a's + space + 720 'b's = 811 chars. The only space (index 90) is
    // more than 100 chars before the 800-char hard boundary, so it must not
    // be used — the split should land exactly at index 800.
    const text = "a".repeat(90) + " " + "b".repeat(720);

    const chunks = chunkPageText(text);

    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toEqual({ index: 0, text: text.slice(0, 800) });
    expect(chunks[1]).toEqual({ index: 1, text: text.slice(800) });
  });

  it("prefers a whitespace boundary within the 100-char lookback window over a hard cut", () => {
    // 750 'a's + space + 100 'b's = 851 chars. The space at index 750 is
    // within 100 chars of the 800-char hard boundary, so the split should
    // land exactly on it instead of cutting the 'b' run.
    const text = "a".repeat(750) + " " + "b".repeat(100);

    const chunks = chunkPageText(text);

    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toEqual({ index: 0, text: "a".repeat(750) });
    expect(chunks[1]).toEqual({ index: 1, text: "b".repeat(100) });
  });

  it("is deterministic across repeated calls on the same input", () => {
    const text = Array.from({ length: 50 }, (_, i) => `word${i}`).join(" ");
    expect(chunkPageText(text)).toEqual(chunkPageText(text));
  });
});

describe("normalizePageText — whitespace collapsing only, no content rewrite", () => {
  it("collapses runs of whitespace/newlines to single spaces and trims", () => {
    expect(normalizePageText("  Hello   \n\n  World  \t")).toBe("Hello World");
  });

  it("does not alter words or characters", () => {
    expect(normalizePageText("CBC Section 1030.2")).toBe("CBC Section 1030.2");
  });
});
