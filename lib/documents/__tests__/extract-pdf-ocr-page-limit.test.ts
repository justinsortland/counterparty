import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Isolated coverage for extractPdfWithOcr()'s page-count-limit check
// (MAX_OCR_PAGES). Unlike extract-pdf-ocr.test.ts (which exercises the real
// pdfjs-dist + tesseract.js pipeline against small synthetic fixtures),
// these tests mock pdfjs-dist, @napi-rs/canvas, and tesseract.js entirely —
// so a page-count boundary (150 pages) can be asserted cheaply, without
// rendering/OCRing a real 150-page PDF. Kept in a separate file because
// vi.mock() is file-scoped/hoisted and would otherwise replace these
// modules for extract-pdf-ocr.test.ts's real-pipeline tests too.
// ---------------------------------------------------------------------------

const { mockGetDocument, mockCreateCanvas, mockCreateWorker } = vi.hoisted(() => ({
  mockGetDocument: vi.fn(),
  mockCreateCanvas: vi.fn(),
  mockCreateWorker: vi.fn(),
}));

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  getDocument: mockGetDocument,
}));

vi.mock("@napi-rs/canvas", () => ({
  createCanvas: mockCreateCanvas,
}));

vi.mock("tesseract.js", () => ({
  default: {
    createWorker: mockCreateWorker,
    OEM: { LSTM_ONLY: 1 },
  },
}));

const { extractPdfWithOcr, OcrExtractionError, MAX_OCR_PAGES } = await import("../extract-pdf-ocr");

function fakePage() {
  return {
    getViewport: vi.fn().mockReturnValue({ width: 10, height: 10 }),
    render: vi.fn().mockReturnValue({ promise: Promise.resolve() }),
  };
}

function buildFakeDoc(numPages: number) {
  return {
    numPages,
    getPage: vi.fn().mockResolvedValue(fakePage()),
    destroy: vi.fn().mockResolvedValue(undefined),
  };
}

beforeEach(() => {
  mockGetDocument.mockReset();
  mockCreateCanvas.mockReset();
  mockCreateWorker.mockReset();

  mockCreateCanvas.mockReturnValue({
    getContext: vi.fn().mockReturnValue({}),
    encode: vi.fn().mockResolvedValue(Buffer.from("fake-png")),
  });
  mockCreateWorker.mockResolvedValue({
    recognize: vi.fn().mockResolvedValue({ data: { text: "sample recognized text" } }),
    terminate: vi.fn().mockResolvedValue(undefined),
  });
});

describe("extractPdfWithOcr — page limit, over MAX_OCR_PAGES", () => {
  it("rejects with OcrExtractionError(PAGE_LIMIT_EXCEEDED) before creating the OCR worker or rendering/OCRing any page", async () => {
    const doc = buildFakeDoc(MAX_OCR_PAGES + 1);
    mockGetDocument.mockReturnValue({ promise: Promise.resolve(doc) });

    try {
      await extractPdfWithOcr(new Uint8Array([1]));
      expect.unreachable("extractPdfWithOcr should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(OcrExtractionError);
      expect((error as InstanceType<typeof OcrExtractionError>).category).toBe("PAGE_LIMIT_EXCEEDED");
    }

    // The expensive per-page OCR loop — and even OCR worker creation — never
    // runs for an over-limit document: the rejection happens purely from the
    // cheap numPages check, not after processing (and discarding) pages.
    expect(mockCreateWorker).not.toHaveBeenCalled();
    expect(doc.getPage).not.toHaveBeenCalled();
    expect(mockCreateCanvas).not.toHaveBeenCalled();
  });
});

describe("extractPdfWithOcr — page limit boundary, exactly MAX_OCR_PAGES", () => {
  it("remains eligible for normal OCR processing at exactly the limit (not rejected)", async () => {
    const doc = buildFakeDoc(MAX_OCR_PAGES);
    mockGetDocument.mockReturnValue({ promise: Promise.resolve(doc) });

    const result = await extractPdfWithOcr(new Uint8Array([1]));

    expect(result.pages).toHaveLength(MAX_OCR_PAGES);
    expect(doc.getPage).toHaveBeenCalledTimes(MAX_OCR_PAGES);
    expect(mockCreateWorker).toHaveBeenCalledTimes(1);
  });
});
