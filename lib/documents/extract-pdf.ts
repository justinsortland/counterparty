// No "server-only" import here (unlike lib/supabase/admin.ts): this module
// is loaded by the review-worker process (scripts/review-worker.ts), a
// plain `tsx`-executed Node script with no Next.js bundler in the loop —
// the "server-only" marker package unconditionally throws when its module
// is actually evaluated outside bundler-managed resolution, which would
// crash the worker on load. This file carries no secrets, only PDF bytes.
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

// ---------------------------------------------------------------------------
// Parser identity — persisted as ArtifactExtraction.parserName/parserVersion
// (see ensure-artifact-extraction.ts). A mismatch between a previously
// persisted row's parserVersion and PDF_PARSER_VERSION triggers
// re-extraction, so bump EXTRACTION_ALGORITHM_VERSION whenever
// normalizePageText()/chunkPageText() change in a way that would materially
// change previously-persisted output, and keep PDFJS_DIST_VERSION in sync
// with the installed pdfjs-dist dependency version.
// ---------------------------------------------------------------------------
export const PDF_PARSER_NAME = "pdfjs-dist";
const PDFJS_DIST_VERSION = "5.4.624";
const EXTRACTION_ALGORITHM_VERSION = 1;
export const PDF_PARSER_VERSION = `${PDFJS_DIST_VERSION}+ext${EXTRACTION_ALGORITHM_VERSION}`;

export type ExtractedChunk = {
  index: number;
  text: string;
};

export type ExtractedPage = {
  pageNumber: number; // 1-based
  chunks: ExtractedChunk[];
};

export type ExtractedPdf = {
  pages: ExtractedPage[];
};

// Bounded, non-content failure categories that extractPdf() can throw.
// ENCRYPTED_OR_PASSWORD_PROTECTED is detected via the failure's `name`
// (pdfjs-dist tags this internally as "PasswordException" — see the
// catch block below for why we match on `name` rather than `instanceof`).
// pdfjs-dist does not otherwise reliably distinguish a structurally corrupt
// file from other unsupported/malformed-input shapes in its public error
// surface, so every other document-loading/parsing failure collapses to the
// coarser PARSE_FAILED rather than guessing at a false level of precision.
export type PdfExtractionFailureCategory =
  | "ENCRYPTED_OR_PASSWORD_PROTECTED"
  | "NO_TEXT_LAYER"
  | "PARSE_FAILED";

// Carries ONLY a bounded category — never the triggering pdfjs-dist
// exception, its message, or any document content. extractPdf() never lets
// any other thrown value escape uncaught.
export class PdfExtractionError extends Error {
  readonly category: PdfExtractionFailureCategory;

  constructor(category: PdfExtractionFailureCategory) {
    super(`PDF extraction unavailable: ${category}`);
    this.name = "PdfExtractionError";
    this.category = category;
  }
}

// Deterministic per-page chunk target, in characters. Chosen after
// inspecting this codebase's eval fixtures (evals/cases/*.json artifacts
// range roughly 64KB-1.75MB of raw PDF bytes per file); extracted plain
// text from a single PDF page is typically a small fraction of the page's
// raw byte size. 800 characters (~150 words) keeps each chunk short enough
// to cite precisely as a future evidence excerpt while still capturing a
// meaningful unit of text (a paragraph or a handful of spec lines), without
// producing an excessive number of chunks per page for typical plan-check
// documents (site plans, structural calcs, geotech/energy reports).
const CHUNK_TARGET_CHARS = 800;

// How far back from a hard CHUNK_TARGET_CHARS boundary to look for a space
// to split on instead of cutting mid-word. Purely a readability
// improvement — chunking remains fully deterministic either way, and falls
// back to a hard character-boundary split if no space is found in this
// window.
const CHUNK_LOOKBACK_CHARS = 100;

// A document is treated as having no usable text layer (as opposed to a
// technically-successful-but-empty extraction) when the total extracted
// character count across all pages, after whitespace normalization, is at
// or below this tiny noise threshold — small enough that no realistic
// text-bearing single page would fall under it, but large enough to absorb
// the rare stray glyph pdfjs-dist may decode from an otherwise image-only
// scanned page.
const NO_TEXT_LAYER_CHAR_THRESHOLD = 10;

// Exported for testability only (see lib/ai/reviewer.ts's buildSystemPrompt
// for the same precedent) — production code only reaches these via
// extractPdf() below.
//
// Collapses whitespace/newline artifacts from the PDF text layer into
// single spaces and trims the page. Does not rewrite words/characters.
export function normalizePageText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

// Simple deterministic character-based chunking within one page's already-
// normalized (single-spaced, single-line) text. A page shorter than
// CHUNK_TARGET_CHARS remains exactly one chunk. No semantic chunking, no
// randomness, no model involvement.
export function chunkPageText(text: string): ExtractedChunk[] {
  if (text.length === 0) return [];
  if (text.length <= CHUNK_TARGET_CHARS) {
    return [{ index: 0, text }];
  }

  const chunkTexts: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + CHUNK_TARGET_CHARS, text.length);
    if (end < text.length) {
      const lookbackFloor = Math.max(start, end - CHUNK_LOOKBACK_CHARS);
      let splitAt = -1;
      for (let i = end; i > lookbackFloor; i--) {
        if (text[i] === " ") {
          splitAt = i;
          break;
        }
      }
      if (splitAt > start) {
        end = splitAt;
      }
    }
    chunkTexts.push(text.slice(start, end).trim());
    start = end;
    while (start < text.length && text[start] === " ") start++;
  }

  return chunkTexts.filter((t) => t.length > 0).map((t, index) => ({ index, text: t }));
}

type LoadedPdfDocument = Awaited<ReturnType<typeof getDocument>["promise"]>;

// Parses PDF bytes into page-aware, deterministically chunked text.
// Never throws a raw pdfjs-dist exception, its message, or any value that
// could carry document content — every failure path is mapped to a
// PdfExtractionError carrying only a bounded category. Never logs anything.
export async function extractPdf(bytes: Uint8Array): Promise<ExtractedPdf> {
  let doc: LoadedPdfDocument | undefined;
  try {
    doc = await getDocument({
      data: bytes,
      verbosity: 0,
      isEvalSupported: false,
    }).promise;

    const pages: ExtractedPage[] = [];
    let totalChars = 0;

    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      const rawText = content.items
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ");
      const normalized = normalizePageText(rawText);
      totalChars += normalized.length;
      pages.push({ pageNumber, chunks: chunkPageText(normalized) });
    }

    if (totalChars <= NO_TEXT_LAYER_CHAR_THRESHOLD) {
      throw new PdfExtractionError("NO_TEXT_LAYER");
    }

    return { pages };
  } catch (error) {
    if (error instanceof PdfExtractionError) {
      throw error;
    }
    // pdfjs-dist does not export its PasswordException class from its
    // public entry point, so we detect it the same way pdfjs-dist's own
    // internal re-serialization logic does: by the fixed `name` string its
    // BaseException hierarchy assigns ("PasswordException"), never by
    // reading `.message` (which could theoretically echo back
    // document-derived content on some exception shapes).
    const name = (error as { name?: unknown } | null)?.name;
    if (name === "PasswordException") {
      throw new PdfExtractionError("ENCRYPTED_OR_PASSWORD_PROTECTED");
    }
    // Any other failure (malformed structure, unsupported feature, etc.) —
    // deliberately never re-thrown or logged as-is; pdfjs-dist error
    // objects can embed fragments of document structure in their own
    // messages.
    throw new PdfExtractionError("PARSE_FAILED");
  } finally {
    await doc?.destroy().catch(() => {});
  }
}
