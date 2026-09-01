import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// ensureArtifactExtraction() orchestrates: look up an existing
// ArtifactExtraction row, reuse it if its parserName/parserVersion match the
// current constants, otherwise download (for PDFs) + extract + upsert the
// result. Collaborators (db, the worker-safe Supabase admin client,
// extractPdf) are mocked so no real DB/storage/pdfjs-dist parsing happens —
// following the same "@/..." aliased-specifier mocking convention as
// lib/jobs/__tests__/process-review-job.test.ts (this codebase's Vitest
// setup has no path-alias resolution configured).
// ---------------------------------------------------------------------------

const {
  mockFindUnique,
  mockUpsert,
  mockDownload,
  mockFrom,
  mockCreateWorkerAdminClient,
  mockExtractPdf,
  mockExtractPdfWithOcr,
  mockExtractDocx,
} = vi.hoisted(() => ({
  mockFindUnique: vi.fn(),
  mockUpsert: vi.fn(),
  mockDownload: vi.fn(),
  mockFrom: vi.fn(),
  mockCreateWorkerAdminClient: vi.fn(),
  mockExtractPdf: vi.fn(),
  mockExtractPdfWithOcr: vi.fn(),
  mockExtractDocx: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    artifactExtraction: {
      findUnique: mockFindUnique,
      upsert: mockUpsert,
    },
  },
}));

vi.mock("@/lib/supabase/admin-worker", () => ({
  createWorkerAdminClient: mockCreateWorkerAdminClient,
}));

vi.mock("@/lib/documents/extract-pdf", async () => {
  const actual = await vi.importActual<typeof import("../extract-pdf")>("../extract-pdf");
  return {
    ...actual,
    extractPdf: mockExtractPdf,
  };
});

// extractPdfWithOcr is mocked the same way extractPdf is above — real OCR
// (tesseract.js) runs are already exercised thoroughly against a real
// synthetic scanned-PDF fixture in extract-pdf-ocr.test.ts; this file's
// concern is ensureArtifactExtraction()'s own orchestration/caching logic,
// which is independent of OCR's actual recognition behavior.
vi.mock("@/lib/documents/extract-pdf-ocr", async () => {
  const actual = await vi.importActual<typeof import("../extract-pdf-ocr")>("../extract-pdf-ocr");
  return {
    ...actual,
    extractPdfWithOcr: mockExtractPdfWithOcr,
  };
});

// extractDocx is mocked the same way — real mammoth parsing against real
// synthetic fixtures is exercised thoroughly in extract-docx.test.ts; this
// file's concern is ensureArtifactExtraction()'s own orchestration/caching
// logic, independent of mammoth's actual parsing behavior. Also lets tests
// assert extractDocx is NEVER invoked for PDF artifacts, and extractPdf/
// extractPdfWithOcr are NEVER invoked for DOCX artifacts.
vi.mock("@/lib/documents/extract-docx", async () => {
  const actual = await vi.importActual<typeof import("../extract-docx")>("../extract-docx");
  return {
    ...actual,
    extractDocx: mockExtractDocx,
  };
});

const { ensureArtifactExtraction } = await import("../ensure-artifact-extraction");
const { PDF_PARSER_NAME, PDF_PARSER_VERSION, PdfExtractionError } = await import("../extract-pdf");
const { OCR_ENGINE_NAME, OCR_PARSER_VERSION, OcrExtractionError } = await import("../extract-pdf-ocr");
const { DOCX_PARSER_NAME, DOCX_PARSER_VERSION, DocxExtractionError, MAX_DOCX_SIZE_BYTES } = await import(
  "../extract-docx"
);

const OCR_FALLBACK_PARSER_NAME = `${PDF_PARSER_NAME}+${OCR_ENGINE_NAME}`;
const OCR_FALLBACK_PARSER_VERSION = `${PDF_PARSER_VERSION}+${OCR_PARSER_VERSION}`;

const ARTIFACT_PDF = {
  id: "artifact-1",
  mimeType: "application/pdf",
  storagePath: "ws-1/sub-1/uuid-plans.pdf",
  sizeBytes: 50_000,
};

const ARTIFACT_NON_PDF = {
  id: "artifact-2",
  mimeType: "text/plain",
  storagePath: "ws-1/sub-1/uuid-notes.txt",
  sizeBytes: 1_000,
};

const ARTIFACT_DOCX = {
  id: "artifact-3",
  mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  storagePath: "ws-1/sub-1/uuid-narrative.docx",
  sizeBytes: 50_000,
};

const FAKE_EXTRACTED = { pages: [{ pageNumber: 1, chunks: [{ index: 0, text: "hello" }] }] };
const FAKE_OCR_EXTRACTED = {
  pages: [{ pageNumber: 1, chunks: [{ index: 0, text: "ocr recovered text" }] }],
};
const FAKE_DOCX_EXTRACTED = {
  pages: [{ pageNumber: 1, chunks: [{ index: 0, text: "docx recovered text" }] }],
};

beforeEach(() => {
  mockFindUnique.mockReset();
  mockUpsert.mockReset();
  mockDownload.mockReset();
  mockFrom.mockReset();
  mockCreateWorkerAdminClient.mockReset();
  mockExtractPdf.mockReset();
  mockExtractPdfWithOcr.mockReset();
  mockExtractDocx.mockReset();

  mockFrom.mockReturnValue({ download: mockDownload });
  mockCreateWorkerAdminClient.mockReturnValue({ storage: { from: mockFrom } });
  mockDownload.mockResolvedValue({
    data: { arrayBuffer: async () => new ArrayBuffer(4) },
    error: null,
  });
  mockUpsert.mockImplementation(async (args: { create: Record<string, unknown> }) => ({
    id: "row-1",
    ...args.create,
  }));
  mockExtractPdf.mockResolvedValue(FAKE_EXTRACTED);
  mockExtractPdfWithOcr.mockResolvedValue(FAKE_OCR_EXTRACTED);
  mockExtractDocx.mockResolvedValue(FAKE_DOCX_EXTRACTED);
});

describe("ensureArtifactExtraction — no existing row", () => {
  it("downloads and extracts a PDF artifact, persisting SUCCEEDED with extractionMethod TEXT_LAYER, and never invokes OCR", async () => {
    mockFindUnique.mockResolvedValue(null);

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockCreateWorkerAdminClient).toHaveBeenCalledTimes(1);
    expect(mockFrom).toHaveBeenCalledWith("artifacts");
    expect(mockDownload).toHaveBeenCalledWith(ARTIFACT_PDF.storagePath);
    expect(mockExtractPdf).toHaveBeenCalledTimes(1);
    expect(mockExtractPdfWithOcr).not.toHaveBeenCalled();
    expect(mockExtractDocx).not.toHaveBeenCalled();
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { artifactId: ARTIFACT_PDF.id },
        create: expect.objectContaining({
          artifactId: ARTIFACT_PDF.id,
          status: "SUCCEEDED",
          parserName: PDF_PARSER_NAME,
          parserVersion: PDF_PARSER_VERSION,
          extractionMethod: "TEXT_LAYER",
          pages: FAKE_EXTRACTED.pages,
          unavailableReason: null,
        }),
      })
    );
  });

  it("persists UNAVAILABLE/UNSUPPORTED_MIME_TYPE for a non-PDF, non-DOCX artifact WITHOUT downloading or parsing", async () => {
    mockFindUnique.mockResolvedValue(null);

    await ensureArtifactExtraction(ARTIFACT_NON_PDF);

    expect(mockCreateWorkerAdminClient).not.toHaveBeenCalled();
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockExtractPdf).not.toHaveBeenCalled();
    expect(mockExtractDocx).not.toHaveBeenCalled();
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { artifactId: ARTIFACT_NON_PDF.id },
        create: expect.objectContaining({
          status: "UNAVAILABLE",
          unavailableReason: "UNSUPPORTED_MIME_TYPE",
        }),
      })
    );
  });

  it("persists UNAVAILABLE with only the extraction error's bounded category — never a raw message — for a non-OCR-eligible category", async () => {
    mockFindUnique.mockResolvedValue(null);
    mockExtractPdf.mockRejectedValue(new PdfExtractionError("PARSE_FAILED"));

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockExtractPdfWithOcr).not.toHaveBeenCalled();
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "UNAVAILABLE",
          unavailableReason: "PARSE_FAILED",
        }),
      })
    );
    const persistedCreate = mockUpsert.mock.calls[0][0].create;
    expect(JSON.stringify(persistedCreate)).not.toMatch(/PDF extraction unavailable/);
    expect(JSON.stringify(persistedCreate)).not.toMatch(/OCR extraction unavailable/);
  });

  it("does not invoke OCR for ENCRYPTED_OR_PASSWORD_PROTECTED", async () => {
    mockFindUnique.mockResolvedValue(null);
    mockExtractPdf.mockRejectedValue(new PdfExtractionError("ENCRYPTED_OR_PASSWORD_PROTECTED"));

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockExtractPdfWithOcr).not.toHaveBeenCalled();
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "UNAVAILABLE",
          unavailableReason: "ENCRYPTED_OR_PASSWORD_PROTECTED",
          extractionMethod: null,
        }),
      })
    );
  });

  it("propagates an unexpected (non-PdfExtractionError) failure without persisting anything", async () => {
    mockFindUnique.mockResolvedValue(null);
    mockDownload.mockResolvedValue({ data: null, error: { message: "not found" } });

    await expect(ensureArtifactExtraction(ARTIFACT_PDF)).rejects.toThrow();

    expect(mockExtractPdf).not.toHaveBeenCalled();
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});

describe("ensureArtifactExtraction — OCR fallback on NO_TEXT_LAYER", () => {
  it("falls back to OCR on the same downloaded bytes (no second download), persisting SUCCEEDED/OCR", async () => {
    mockFindUnique.mockResolvedValue(null);
    mockExtractPdf.mockRejectedValue(new PdfExtractionError("NO_TEXT_LAYER"));

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockExtractPdf).toHaveBeenCalledTimes(1);
    expect(mockExtractPdfWithOcr).toHaveBeenCalledTimes(1);
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { artifactId: ARTIFACT_PDF.id },
        create: expect.objectContaining({
          status: "SUCCEEDED",
          parserName: OCR_ENGINE_NAME,
          parserVersion: OCR_PARSER_VERSION,
          extractionMethod: "OCR",
          pages: FAKE_OCR_EXTRACTED.pages,
          unavailableReason: null,
        }),
      })
    );
  });

  it("a second call reuses the cached OCR-succeeded row and does not re-run OCR", async () => {
    const ocrRow = {
      id: "row-1",
      artifactId: ARTIFACT_PDF.id,
      status: "SUCCEEDED",
      parserName: OCR_ENGINE_NAME,
      parserVersion: OCR_PARSER_VERSION,
      extractionMethod: "OCR",
      pages: FAKE_OCR_EXTRACTED.pages,
      unavailableReason: null,
      extractedAt: new Date(),
    };
    mockFindUnique.mockResolvedValue(ocrRow);

    const result = await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(result).toBe(ocrRow);
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockExtractPdf).not.toHaveBeenCalled();
    expect(mockExtractPdfWithOcr).not.toHaveBeenCalled();
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("persists UNAVAILABLE/NO_TEXT_LAYER when OCR runs but recovers no usable text, and does not re-attempt OCR on a later call", async () => {
    mockFindUnique.mockResolvedValue(null);
    mockExtractPdf.mockRejectedValue(new PdfExtractionError("NO_TEXT_LAYER"));
    mockExtractPdfWithOcr.mockRejectedValue(new OcrExtractionError("NO_TEXT_RECOVERED"));

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockExtractPdfWithOcr).toHaveBeenCalledTimes(1);
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "UNAVAILABLE",
          unavailableReason: "NO_TEXT_LAYER",
          extractionMethod: null,
          parserName: OCR_FALLBACK_PARSER_NAME,
          parserVersion: OCR_FALLBACK_PARSER_VERSION,
        }),
      })
    );
    const persistedCreate = mockUpsert.mock.calls[0][0].create;
    expect(JSON.stringify(persistedCreate)).not.toMatch(/OCR extraction unavailable/);

    // Second call for the same artifact: the row persisted above now has a
    // current combined identity, so it is reused without re-attempting OCR.
    mockFindUnique.mockResolvedValue({
      id: "row-1",
      artifactId: ARTIFACT_PDF.id,
      status: "UNAVAILABLE",
      parserName: OCR_FALLBACK_PARSER_NAME,
      parserVersion: OCR_FALLBACK_PARSER_VERSION,
      extractionMethod: null,
      pages: null,
      unavailableReason: "NO_TEXT_LAYER",
      extractedAt: new Date(),
    });
    mockExtractPdfWithOcr.mockClear();

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockExtractPdfWithOcr).not.toHaveBeenCalled();
  });

  it("persists UNAVAILABLE/OCR_FAILED (not raw error) when the OCR pipeline itself fails, and terminates cleanly on a later call rather than retrying", async () => {
    mockFindUnique.mockResolvedValue(null);
    mockExtractPdf.mockRejectedValue(new PdfExtractionError("NO_TEXT_LAYER"));
    mockExtractPdfWithOcr.mockRejectedValue(new OcrExtractionError("OCR_ENGINE_FAILED"));

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "UNAVAILABLE",
          unavailableReason: "OCR_FAILED",
          extractionMethod: null,
          parserName: OCR_FALLBACK_PARSER_NAME,
          parserVersion: OCR_FALLBACK_PARSER_VERSION,
        }),
      })
    );
    const persistedCreate = mockUpsert.mock.calls[0][0].create;
    expect(JSON.stringify(persistedCreate)).not.toMatch(/OCR extraction unavailable/);

    mockFindUnique.mockResolvedValue({
      id: "row-1",
      artifactId: ARTIFACT_PDF.id,
      status: "UNAVAILABLE",
      parserName: OCR_FALLBACK_PARSER_NAME,
      parserVersion: OCR_FALLBACK_PARSER_VERSION,
      extractionMethod: null,
      pages: null,
      unavailableReason: "OCR_FAILED",
      extractedAt: new Date(),
    });
    mockExtractPdfWithOcr.mockClear();

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockExtractPdfWithOcr).not.toHaveBeenCalled();
  });

  it("propagates a non-OcrExtractionError OCR failure without persisting anything", async () => {
    mockFindUnique.mockResolvedValue(null);
    mockExtractPdf.mockRejectedValue(new PdfExtractionError("NO_TEXT_LAYER"));
    mockExtractPdfWithOcr.mockRejectedValue(new Error("unexpected"));

    await expect(ensureArtifactExtraction(ARTIFACT_PDF)).rejects.toThrow("unexpected");

    expect(mockUpsert).not.toHaveBeenCalled();
  });
});

describe("ensureArtifactExtraction — existing row, current parser version", () => {
  it("reuses an existing SUCCEEDED row without downloading or parsing again", async () => {
    const existing = {
      id: "row-1",
      artifactId: ARTIFACT_PDF.id,
      status: "SUCCEEDED",
      parserName: PDF_PARSER_NAME,
      parserVersion: PDF_PARSER_VERSION,
      pages: FAKE_EXTRACTED.pages,
      unavailableReason: null,
      extractedAt: new Date(),
    };
    mockFindUnique.mockResolvedValue(existing);

    const result = await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(result).toBe(existing);
    expect(mockCreateWorkerAdminClient).not.toHaveBeenCalled();
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockExtractPdf).not.toHaveBeenCalled();
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("reuses an existing UNAVAILABLE row without downloading or parsing again (non-OCR-eligible reason under the plain text-layer identity)", async () => {
    const existing = {
      id: "row-1",
      artifactId: ARTIFACT_PDF.id,
      status: "UNAVAILABLE",
      parserName: PDF_PARSER_NAME,
      parserVersion: PDF_PARSER_VERSION,
      pages: null,
      unavailableReason: "PARSE_FAILED",
      extractedAt: new Date(),
    };
    mockFindUnique.mockResolvedValue(existing);

    const result = await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(result).toBe(existing);
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockExtractPdf).not.toHaveBeenCalled();
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});

describe("ensureArtifactExtraction — historical pre-OCR NO_TEXT_LAYER row is stale", () => {
  it("treats a NO_TEXT_LAYER row stored under the plain text-layer identity (pre-OCR-fallback era) as stale, and re-runs native extraction + the OCR fallback", async () => {
    const existing = {
      id: "row-1",
      artifactId: ARTIFACT_PDF.id,
      status: "UNAVAILABLE",
      parserName: PDF_PARSER_NAME,
      parserVersion: PDF_PARSER_VERSION,
      extractionMethod: null,
      pages: null,
      unavailableReason: "NO_TEXT_LAYER",
      extractedAt: new Date(),
    };
    mockFindUnique.mockResolvedValue(existing);
    mockExtractPdf.mockRejectedValue(new PdfExtractionError("NO_TEXT_LAYER"));

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockExtractPdf).toHaveBeenCalledTimes(1);
    expect(mockExtractPdfWithOcr).toHaveBeenCalledTimes(1);
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { artifactId: ARTIFACT_PDF.id },
        update: expect.objectContaining({
          status: "SUCCEEDED",
          parserName: OCR_ENGINE_NAME,
          parserVersion: OCR_PARSER_VERSION,
          extractionMethod: "OCR",
          pages: FAKE_OCR_EXTRACTED.pages,
        }),
      })
    );
  });

  it("does NOT treat a NO_TEXT_LAYER row stored under the OCR-fallback identity as stale (only the plain text-layer identity is historical)", async () => {
    const existing = {
      id: "row-1",
      artifactId: ARTIFACT_PDF.id,
      status: "UNAVAILABLE",
      parserName: OCR_FALLBACK_PARSER_NAME,
      parserVersion: OCR_FALLBACK_PARSER_VERSION,
      extractionMethod: null,
      pages: null,
      unavailableReason: "NO_TEXT_LAYER",
      extractedAt: new Date(),
    };
    mockFindUnique.mockResolvedValue(existing);

    const result = await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(result).toBe(existing);
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockExtractPdfWithOcr).not.toHaveBeenCalled();
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});

describe("ensureArtifactExtraction — OCR page limit exceeded", () => {
  it("persists UNAVAILABLE/OCR_PAGE_LIMIT_EXCEEDED (never a truncated SUCCEEDED result) when the OCR fallback reports the page limit exceeded, and a later call reuses it without re-attempting", async () => {
    mockFindUnique.mockResolvedValue(null);
    mockExtractPdf.mockRejectedValue(new PdfExtractionError("NO_TEXT_LAYER"));
    mockExtractPdfWithOcr.mockRejectedValue(new OcrExtractionError("PAGE_LIMIT_EXCEEDED"));

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockExtractPdfWithOcr).toHaveBeenCalledTimes(1);
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "UNAVAILABLE",
          unavailableReason: "OCR_PAGE_LIMIT_EXCEEDED",
          extractionMethod: null,
          parserName: OCR_FALLBACK_PARSER_NAME,
          parserVersion: OCR_FALLBACK_PARSER_VERSION,
        }),
      })
    );
    const persistedCreate = mockUpsert.mock.calls[0][0].create;
    expect(persistedCreate.status).not.toBe("SUCCEEDED");
    expect(JSON.stringify(persistedCreate)).not.toMatch(/OCR extraction unavailable/);

    mockFindUnique.mockResolvedValue({
      id: "row-1",
      artifactId: ARTIFACT_PDF.id,
      status: "UNAVAILABLE",
      parserName: OCR_FALLBACK_PARSER_NAME,
      parserVersion: OCR_FALLBACK_PARSER_VERSION,
      extractionMethod: null,
      pages: null,
      unavailableReason: "OCR_PAGE_LIMIT_EXCEEDED",
      extractedAt: new Date(),
    });
    mockExtractPdfWithOcr.mockClear();

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockExtractPdfWithOcr).not.toHaveBeenCalled();
  });
});

describe("ensureArtifactExtraction — existing row, stale parser version", () => {
  it("re-downloads and re-extracts a PDF artifact when parserVersion no longer matches", async () => {
    const existing = {
      id: "row-1",
      artifactId: ARTIFACT_PDF.id,
      status: "SUCCEEDED",
      parserName: PDF_PARSER_NAME,
      parserVersion: "0.0.0-old",
      pages: [{ pageNumber: 1, chunks: [{ index: 0, text: "old" }] }],
      unavailableReason: null,
      extractedAt: new Date(),
    };
    mockFindUnique.mockResolvedValue(existing);

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockExtractPdf).toHaveBeenCalledTimes(1);
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { artifactId: ARTIFACT_PDF.id },
        update: expect.objectContaining({
          status: "SUCCEEDED",
          parserName: PDF_PARSER_NAME,
          parserVersion: PDF_PARSER_VERSION,
          pages: FAKE_EXTRACTED.pages,
        }),
      })
    );
  });

  it("short-circuits to UNSUPPORTED_MIME_TYPE without downloading, even for a stale-version non-PDF row", async () => {
    const existing = {
      id: "row-1",
      artifactId: ARTIFACT_NON_PDF.id,
      status: "UNAVAILABLE",
      parserName: PDF_PARSER_NAME,
      parserVersion: "0.0.0-old",
      pages: null,
      unavailableReason: "UNSUPPORTED_MIME_TYPE",
      extractedAt: new Date(),
    };
    mockFindUnique.mockResolvedValue(existing);

    await ensureArtifactExtraction(ARTIFACT_NON_PDF);

    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockExtractPdf).not.toHaveBeenCalled();
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          status: "UNAVAILABLE",
          unavailableReason: "UNSUPPORTED_MIME_TYPE",
          parserVersion: PDF_PARSER_VERSION,
        }),
      })
    );
  });

  it("re-runs native extraction AND OCR when a cached OCR-succeeded row's OCR parserVersion is stale", async () => {
    const existing = {
      id: "row-1",
      artifactId: ARTIFACT_PDF.id,
      status: "SUCCEEDED",
      parserName: OCR_ENGINE_NAME,
      parserVersion: "old-ocr-version",
      extractionMethod: "OCR",
      pages: [{ pageNumber: 1, chunks: [{ index: 0, text: "old ocr text" }] }],
      unavailableReason: null,
      extractedAt: new Date(),
    };
    mockFindUnique.mockResolvedValue(existing);
    mockExtractPdf.mockRejectedValue(new PdfExtractionError("NO_TEXT_LAYER"));

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockExtractPdf).toHaveBeenCalledTimes(1);
    expect(mockExtractPdfWithOcr).toHaveBeenCalledTimes(1);
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { artifactId: ARTIFACT_PDF.id },
        update: expect.objectContaining({
          status: "SUCCEEDED",
          parserName: OCR_ENGINE_NAME,
          parserVersion: OCR_PARSER_VERSION,
          extractionMethod: "OCR",
          pages: FAKE_OCR_EXTRACTED.pages,
        }),
      })
    );
  });

  it("re-triggers the OCR fallback when a cached fallback-failure row's combined identity is stale", async () => {
    const existing = {
      id: "row-1",
      artifactId: ARTIFACT_PDF.id,
      status: "UNAVAILABLE",
      parserName: OCR_FALLBACK_PARSER_NAME,
      parserVersion: "pdfjs-dist+old-ocr-version",
      extractionMethod: null,
      pages: null,
      unavailableReason: "NO_TEXT_LAYER",
      extractedAt: new Date(),
    };
    mockFindUnique.mockResolvedValue(existing);
    mockExtractPdf.mockRejectedValue(new PdfExtractionError("NO_TEXT_LAYER"));

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockExtractPdf).toHaveBeenCalledTimes(1);
    expect(mockExtractPdfWithOcr).toHaveBeenCalledTimes(1);
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          status: "SUCCEEDED",
          parserName: OCR_ENGINE_NAME,
          parserVersion: OCR_PARSER_VERSION,
          extractionMethod: "OCR",
        }),
      })
    );
  });
});

describe("ensureArtifactExtraction — DOCX, no existing row", () => {
  it("downloads and extracts a DOCX artifact, persisting SUCCEEDED with extractionMethod DOCX_TEXT, and never invokes PDF/OCR parsing", async () => {
    mockFindUnique.mockResolvedValue(null);

    await ensureArtifactExtraction(ARTIFACT_DOCX);

    expect(mockCreateWorkerAdminClient).toHaveBeenCalledTimes(1);
    expect(mockFrom).toHaveBeenCalledWith("artifacts");
    expect(mockDownload).toHaveBeenCalledWith(ARTIFACT_DOCX.storagePath);
    expect(mockExtractDocx).toHaveBeenCalledTimes(1);
    expect(mockExtractPdf).not.toHaveBeenCalled();
    expect(mockExtractPdfWithOcr).not.toHaveBeenCalled();
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { artifactId: ARTIFACT_DOCX.id },
        create: expect.objectContaining({
          artifactId: ARTIFACT_DOCX.id,
          status: "SUCCEEDED",
          parserName: DOCX_PARSER_NAME,
          parserVersion: DOCX_PARSER_VERSION,
          extractionMethod: "DOCX_TEXT",
          pages: FAKE_DOCX_EXTRACTED.pages,
          unavailableReason: null,
        }),
      })
    );
  });

  it("persists UNAVAILABLE/PARSE_FAILED (never a raw message) for a malformed DOCX, without crashing", async () => {
    mockFindUnique.mockResolvedValue(null);
    mockExtractDocx.mockRejectedValue(new DocxExtractionError("PARSE_FAILED"));

    await ensureArtifactExtraction(ARTIFACT_DOCX);

    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "UNAVAILABLE",
          unavailableReason: "PARSE_FAILED",
          parserName: DOCX_PARSER_NAME,
          parserVersion: DOCX_PARSER_VERSION,
          extractionMethod: null,
        }),
      })
    );
    const persistedCreate = mockUpsert.mock.calls[0][0].create;
    expect(JSON.stringify(persistedCreate)).not.toMatch(/DOCX extraction unavailable/);
  });

  it("persists UNAVAILABLE/NO_EXTRACTABLE_TEXT for an essentially-blank DOCX, and does not re-attempt parsing on a later call", async () => {
    mockFindUnique.mockResolvedValue(null);
    mockExtractDocx.mockRejectedValue(new DocxExtractionError("NO_EXTRACTABLE_TEXT"));

    await ensureArtifactExtraction(ARTIFACT_DOCX);

    expect(mockExtractDocx).toHaveBeenCalledTimes(1);
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "UNAVAILABLE",
          unavailableReason: "NO_EXTRACTABLE_TEXT",
          parserName: DOCX_PARSER_NAME,
          parserVersion: DOCX_PARSER_VERSION,
        }),
      })
    );

    // Second call: the row persisted above now has a current DOCX identity,
    // so it is reused without re-invoking extractDocx.
    mockFindUnique.mockResolvedValue({
      id: "row-1",
      artifactId: ARTIFACT_DOCX.id,
      status: "UNAVAILABLE",
      parserName: DOCX_PARSER_NAME,
      parserVersion: DOCX_PARSER_VERSION,
      extractionMethod: null,
      pages: null,
      unavailableReason: "NO_EXTRACTABLE_TEXT",
      extractedAt: new Date(),
    });
    mockExtractDocx.mockClear();

    await ensureArtifactExtraction(ARTIFACT_DOCX);

    expect(mockExtractDocx).not.toHaveBeenCalled();
    expect(mockDownload).toHaveBeenCalledTimes(1); // only from the first call
  });

  it("rejects an oversized DOCX as UNAVAILABLE/FILE_TOO_LARGE WITHOUT downloading or invoking the parser, and does not re-attempt on a later call", async () => {
    const oversized = { ...ARTIFACT_DOCX, sizeBytes: MAX_DOCX_SIZE_BYTES + 1 };
    mockFindUnique.mockResolvedValue(null);

    await ensureArtifactExtraction(oversized);

    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockExtractDocx).not.toHaveBeenCalled();
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "UNAVAILABLE",
          unavailableReason: "FILE_TOO_LARGE",
          parserName: DOCX_PARSER_NAME,
          parserVersion: DOCX_PARSER_VERSION,
        }),
      })
    );
    const persistedCreate = mockUpsert.mock.calls[0][0].create;
    expect(persistedCreate.status).not.toBe("SUCCEEDED");

    mockFindUnique.mockResolvedValue({
      id: "row-1",
      artifactId: oversized.id,
      status: "UNAVAILABLE",
      parserName: DOCX_PARSER_NAME,
      parserVersion: DOCX_PARSER_VERSION,
      extractionMethod: null,
      pages: null,
      unavailableReason: "FILE_TOO_LARGE",
      extractedAt: new Date(),
    });

    await ensureArtifactExtraction(oversized);

    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockExtractDocx).not.toHaveBeenCalled();
  });

  it("a DOCX artifact exactly at the size limit is still eligible for normal processing", async () => {
    const atLimit = { ...ARTIFACT_DOCX, sizeBytes: MAX_DOCX_SIZE_BYTES };
    mockFindUnique.mockResolvedValue(null);

    await ensureArtifactExtraction(atLimit);

    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockExtractDocx).toHaveBeenCalledTimes(1);
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ status: "SUCCEEDED" }),
      })
    );
  });

  it("propagates an unexpected (non-DocxExtractionError) failure without persisting anything", async () => {
    mockFindUnique.mockResolvedValue(null);
    mockDownload.mockResolvedValue({ data: null, error: { message: "not found" } });

    await expect(ensureArtifactExtraction(ARTIFACT_DOCX)).rejects.toThrow();

    expect(mockExtractDocx).not.toHaveBeenCalled();
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});

describe("ensureArtifactExtraction — DOCX cache reuse and version invalidation", () => {
  it("reuses an existing SUCCEEDED DOCX row without downloading or parsing again", async () => {
    const existing = {
      id: "row-1",
      artifactId: ARTIFACT_DOCX.id,
      status: "SUCCEEDED",
      parserName: DOCX_PARSER_NAME,
      parserVersion: DOCX_PARSER_VERSION,
      extractionMethod: "DOCX_TEXT",
      pages: FAKE_DOCX_EXTRACTED.pages,
      unavailableReason: null,
      extractedAt: new Date(),
    };
    mockFindUnique.mockResolvedValue(existing);

    const result = await ensureArtifactExtraction(ARTIFACT_DOCX);

    expect(result).toBe(existing);
    expect(mockCreateWorkerAdminClient).not.toHaveBeenCalled();
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockExtractDocx).not.toHaveBeenCalled();
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("re-downloads and re-extracts a DOCX artifact when a cached row's parserVersion is stale", async () => {
    const existing = {
      id: "row-1",
      artifactId: ARTIFACT_DOCX.id,
      status: "SUCCEEDED",
      parserName: DOCX_PARSER_NAME,
      parserVersion: "0.0.0-old+docx0",
      extractionMethod: "DOCX_TEXT",
      pages: [{ pageNumber: 1, chunks: [{ index: 0, text: "old" }] }],
      unavailableReason: null,
      extractedAt: new Date(),
    };
    mockFindUnique.mockResolvedValue(existing);

    await ensureArtifactExtraction(ARTIFACT_DOCX);

    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockExtractDocx).toHaveBeenCalledTimes(1);
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { artifactId: ARTIFACT_DOCX.id },
        update: expect.objectContaining({
          status: "SUCCEEDED",
          parserName: DOCX_PARSER_NAME,
          parserVersion: DOCX_PARSER_VERSION,
          pages: FAKE_DOCX_EXTRACTED.pages,
        }),
      })
    );
  });
});

describe("ensureArtifactExtraction — DOCX/PDF cross-invocation isolation", () => {
  it("never invokes extractDocx for a PDF artifact", async () => {
    mockFindUnique.mockResolvedValue(null);

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockExtractDocx).not.toHaveBeenCalled();
  });

  it("never invokes extractDocx for a PDF artifact even on the NO_TEXT_LAYER/OCR-fallback path", async () => {
    mockFindUnique.mockResolvedValue(null);
    mockExtractPdf.mockRejectedValue(new PdfExtractionError("NO_TEXT_LAYER"));

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockExtractDocx).not.toHaveBeenCalled();
  });

  it("never invokes extractPdf or extractPdfWithOcr for a DOCX artifact", async () => {
    mockFindUnique.mockResolvedValue(null);

    await ensureArtifactExtraction(ARTIFACT_DOCX);

    expect(mockExtractPdf).not.toHaveBeenCalled();
    expect(mockExtractPdfWithOcr).not.toHaveBeenCalled();
  });
});
