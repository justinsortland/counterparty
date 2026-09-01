import { describe, it, expect, vi, beforeEach } from "vitest";
import { buildScannedPdf, OCR_FIXTURE_LINES } from "./ocr-fixtures";

// ---------------------------------------------------------------------------
// Regression test for the real sequential-parser buffer-sharing bug: prior
// coverage in ensure-artifact-extraction.test.ts mocks extractPdf() and
// extractPdfWithOcr() SEPARATELY, so it never exercised the real pdfjs-dist
// behavior where a getDocument() call detaches/transfers its input
// ArrayBuffer as a side effect — which meant a second getDocument() call
// (the OCR fallback) reusing the SAME underlying buffer as the first
// (native) call would throw DataCloneError in real usage, never caught by
// those mocked tests.
//
// This file mocks ONLY the download/persistence layers (db, the worker-safe
// Supabase admin client) — extractPdf() and extractPdfWithOcr() are the
// REAL implementations, run against a real synthetic scanned-PDF fixture
// (ocr-fixtures.ts, same fixture extract-pdf-ocr.test.ts uses), so the real
// native-parse -> NO_TEXT_LAYER -> real OCR-parse sequence actually runs.
// ---------------------------------------------------------------------------

const { mockFindUnique, mockUpsert, mockDownload, mockFrom, mockCreateWorkerAdminClient } = vi.hoisted(
  () => ({
    mockFindUnique: vi.fn(),
    mockUpsert: vi.fn(),
    mockDownload: vi.fn(),
    mockFrom: vi.fn(),
    mockCreateWorkerAdminClient: vi.fn(),
  })
);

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

// This codebase's Vitest setup has no "@/..." path-alias resolution
// configured (see ensure-artifact-extraction.test.ts's own note on the same
// thing) — these two vi.mock() calls exist SOLELY to make the "@/..."
// specifiers ensure-artifact-extraction.ts imports resolve at all under
// Vitest. They re-export the REAL modules verbatim (importActual, no
// override) — extractPdf()/extractPdfWithOcr() are NOT mocked, which is the
// whole point of this file.
vi.mock("@/lib/documents/extract-pdf", async () => {
  const actual = await vi.importActual<typeof import("../extract-pdf")>("../extract-pdf");
  return { ...actual };
});

vi.mock("@/lib/documents/extract-pdf-ocr", async () => {
  const actual = await vi.importActual<typeof import("../extract-pdf-ocr")>("../extract-pdf-ocr");
  return { ...actual };
});

// Same reason as the two mocks above — this file only exercises the PDF/OCR
// path, but ensure-artifact-extraction.ts also imports "@/lib/documents/
// extract-docx", so this specifier must resolve under Vitest too. Real
// module, no override; DOCX parsing is never invoked by anything this file
// tests.
vi.mock("@/lib/documents/extract-docx", async () => {
  const actual = await vi.importActual<typeof import("../extract-docx")>("../extract-docx");
  return { ...actual };
});

const { ensureArtifactExtraction } = await import("../ensure-artifact-extraction");
const { OCR_ENGINE_NAME, OCR_PARSER_VERSION } = await import("../extract-pdf-ocr");

const OCR_FALLBACK_PARSER_NAME = `pdfjs-dist+${OCR_ENGINE_NAME}`;

const ARTIFACT_PDF = {
  id: "artifact-real-ocr-1",
  mimeType: "application/pdf",
  storagePath: "ws-1/sub-1/uuid-scanned.pdf",
  sizeBytes: 50_000,
};

function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

beforeEach(() => {
  mockFindUnique.mockReset();
  mockUpsert.mockReset();
  mockDownload.mockReset();
  mockFrom.mockReset();
  mockCreateWorkerAdminClient.mockReset();

  mockFrom.mockReturnValue({ download: mockDownload });
  mockCreateWorkerAdminClient.mockReturnValue({ storage: { from: mockFrom } });
  mockUpsert.mockImplementation(async (args: { create: Record<string, unknown> }) => ({
    id: "row-1",
    ...args.create,
  }));
  mockFindUnique.mockResolvedValue(null);
});

describe("ensureArtifactExtraction — real sequential native-then-OCR parse (no mocks on extraction itself)", () => {
  it("downloads a real scanned PDF once, runs real native extraction to NO_TEXT_LAYER, then real OCR extraction on the same downloaded payload, without a DataCloneError/detached-buffer failure", async () => {
    const scannedBytes = buildScannedPdf([OCR_FIXTURE_LINES]);

    // Same-shape download mock as production: one Storage download,
    // returning bytes that ensureArtifactExtraction() must safely share
    // between two independent real pdfjs-dist getDocument() calls.
    mockDownload.mockResolvedValue({
      data: { arrayBuffer: async () => scannedBytes.buffer },
      error: null,
    });

    const result = await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(mockDownload).toHaveBeenCalledTimes(1);

    expect(result.status).toBe("SUCCEEDED");
    expect(result.extractionMethod).toBe("OCR");
    expect(result.parserName).toBe(OCR_ENGINE_NAME);
    expect(result.parserVersion).toBe(OCR_PARSER_VERSION);
    expect(result.unavailableReason).toBeNull();

    const pages = result.pages as unknown as Array<{
      pageNumber: number;
      chunks: Array<{ index: number; text: string }>;
    }>;
    expect(Array.isArray(pages)).toBe(true);
    expect(pages.length).toBeGreaterThanOrEqual(1);
    expect(pages[0].pageNumber).toBe(1);
    expect(pages[0].chunks.length).toBeGreaterThanOrEqual(1);
    pages[0].chunks.forEach((chunk, i) => expect(chunk.index).toBe(i));

    // Structural + fuzzy-content proof OCR genuinely ran (not merely that
    // some extraction succeeded) — never logged, only asserted.
    const pageText = normalize(pages[0].chunks.map((c) => c.text).join(" "));
    for (const phrase of OCR_FIXTURE_LINES) {
      expect(pageText).toContain(normalize(phrase));
    }
  }, 30000);

  it("persists UNAVAILABLE/PARSE_FAILED (real native failure path, never reaching OCR) for a real malformed PDF, with no unhandled buffer error", async () => {
    const malformed = new TextEncoder().encode("this is not a valid PDF file, just plain bytes");
    mockDownload.mockResolvedValue({
      data: { arrayBuffer: async () => malformed.buffer },
      error: null,
    });

    const result = await ensureArtifactExtraction(ARTIFACT_PDF);

    expect(result.status).toBe("UNAVAILABLE");
    expect(result.unavailableReason).toBe("PARSE_FAILED");
    expect(result.parserName).not.toBe(OCR_FALLBACK_PARSER_NAME);
  });
});
