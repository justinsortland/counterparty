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
} = vi.hoisted(() => ({
  mockFindUnique: vi.fn(),
  mockUpsert: vi.fn(),
  mockDownload: vi.fn(),
  mockFrom: vi.fn(),
  mockCreateWorkerAdminClient: vi.fn(),
  mockExtractPdf: vi.fn(),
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

const { ensureArtifactExtraction } = await import("../ensure-artifact-extraction");
const { PDF_PARSER_NAME, PDF_PARSER_VERSION, PdfExtractionError } = await import("../extract-pdf");

const ARTIFACT_PDF = {
  id: "artifact-1",
  mimeType: "application/pdf",
  storagePath: "ws-1/sub-1/uuid-plans.pdf",
};

const ARTIFACT_NON_PDF = {
  id: "artifact-2",
  mimeType: "text/plain",
  storagePath: "ws-1/sub-1/uuid-notes.txt",
};

const FAKE_EXTRACTED = { pages: [{ pageNumber: 1, chunks: [{ index: 0, text: "hello" }] }] };

beforeEach(() => {
  mockFindUnique.mockReset();
  mockUpsert.mockReset();
  mockDownload.mockReset();
  mockFrom.mockReset();
  mockCreateWorkerAdminClient.mockReset();
  mockExtractPdf.mockReset();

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
});

describe("ensureArtifactExtraction — no existing row", () => {
  it("downloads and extracts a PDF artifact, persisting SUCCEEDED", async () => {
    mockFindUnique.mockResolvedValue(null);

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockCreateWorkerAdminClient).toHaveBeenCalledTimes(1);
    expect(mockFrom).toHaveBeenCalledWith("artifacts");
    expect(mockDownload).toHaveBeenCalledWith(ARTIFACT_PDF.storagePath);
    expect(mockExtractPdf).toHaveBeenCalledTimes(1);
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { artifactId: ARTIFACT_PDF.id },
        create: expect.objectContaining({
          artifactId: ARTIFACT_PDF.id,
          status: "SUCCEEDED",
          parserName: PDF_PARSER_NAME,
          parserVersion: PDF_PARSER_VERSION,
          pages: FAKE_EXTRACTED.pages,
          unavailableReason: null,
        }),
      })
    );
  });

  it("persists UNAVAILABLE/UNSUPPORTED_MIME_TYPE for a non-PDF artifact WITHOUT downloading or parsing", async () => {
    mockFindUnique.mockResolvedValue(null);

    await ensureArtifactExtraction(ARTIFACT_NON_PDF);

    expect(mockCreateWorkerAdminClient).not.toHaveBeenCalled();
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockExtractPdf).not.toHaveBeenCalled();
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

  it("persists UNAVAILABLE with only the extraction error's bounded category — never a raw message", async () => {
    mockFindUnique.mockResolvedValue(null);
    mockExtractPdf.mockRejectedValue(new PdfExtractionError("NO_TEXT_LAYER"));

    await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "UNAVAILABLE",
          unavailableReason: "NO_TEXT_LAYER",
        }),
      })
    );
    const persistedCreate = mockUpsert.mock.calls[0][0].create;
    expect(JSON.stringify(persistedCreate)).not.toMatch(/PDF extraction unavailable/);
  });

  it("propagates an unexpected (non-PdfExtractionError) failure without persisting anything", async () => {
    mockFindUnique.mockResolvedValue(null);
    mockDownload.mockResolvedValue({ data: null, error: { message: "not found" } });

    await expect(ensureArtifactExtraction(ARTIFACT_PDF)).rejects.toThrow();

    expect(mockExtractPdf).not.toHaveBeenCalled();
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

  it("reuses an existing UNAVAILABLE row without downloading or parsing again", async () => {
    const existing = {
      id: "row-1",
      artifactId: ARTIFACT_PDF.id,
      status: "UNAVAILABLE",
      parserName: PDF_PARSER_NAME,
      parserVersion: PDF_PARSER_VERSION,
      pages: null,
      unavailableReason: "NO_TEXT_LAYER",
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
});
