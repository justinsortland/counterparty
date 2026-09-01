// DOCX text extraction. Pure module: takes DOCX bytes in, returns
// structured pages out — no Prisma, no Supabase, no Artifact/ReviewJob
// types, no Anthropic. Mirrors extract-pdf.ts's/extract-pdf-ocr.ts's
// logging/error-shape conventions (bounded error categories only, never a
// raw parser exception/message, never the extracted text itself logged).
//
// No "server-only" import, for the same reason as extract-pdf.ts: this must
// stay loadable from the plain `tsx`-executed worker process.
import mammoth from "mammoth";
import { chunkPageText, normalizePageText, type ExtractedPage, type ExtractedPdf } from "./extract-pdf";

// ---------------------------------------------------------------------------
// Parser identity — persisted as ArtifactExtraction.parserName/parserVersion
// (see ensure-artifact-extraction.ts), mirroring PDF_PARSER_NAME/
// PDF_PARSER_VERSION's shape in extract-pdf.ts. Bump
// DOCX_EXTRACTION_ALGORITHM_VERSION whenever this module's own
// normalization/chunking-input logic changes in a way that would materially
// change previously-persisted output (chunkPageText()/normalizePageText()
// themselves are shared with extract-pdf.ts and versioned there); keep
// MAMMOTH_VERSION in sync with the installed `mammoth` dependency version.
// ---------------------------------------------------------------------------
export const DOCX_PARSER_NAME = "mammoth";
const MAMMOTH_VERSION = "1.12.2";
const DOCX_EXTRACTION_ALGORITHM_VERSION = 1;
export const DOCX_PARSER_VERSION = `${MAMMOTH_VERSION}+docx${DOCX_EXTRACTION_ALGORITHM_VERSION}`;

// Same shape as extract-pdf.ts's ExtractedPdf (pages: ExtractedPage[]) — see
// DOCX_PLACEHOLDER_PAGE_NUMBER below for why a DOCX result is always exactly
// one "page".
export type ExtractedDocx = ExtractedPdf;

// DOCX has no stable, stored page-number model — Word's pagination is a
// rendering-time computation (dependent on page size, margins, fonts
// actually installed, print settings, etc.), not a document property this
// parser (or any local parser) can honestly recover. Inventing per-page
// boundaries would misrepresent the source document. Instead, the entire
// DOCX body is treated as ONE logical section with its own deterministic
// chunk sequence, using this fixed placeholder — never a real page number.
//
// IMPORTANT for a later commit wiring DOCX into the reviewer/evidence
// catalog or any UI: this value must NOT be rendered as "Page 1" the way a
// real PDF pageNumber is (see extract-pdf.ts's ExtractedPage/DOCUMENT_EXCERPT
// evidence in lib/ai/reviewer.ts) — that would misleadingly imply DOCX has
// real page boundaries when it does not. A future consumer needs its own
// DOCX-vs-PDF branch (e.g. rendering "Section N" or omitting a page label
// entirely for DOCX-sourced excerpts) rather than treating this field
// uniformly across both source types.
export const DOCX_PLACEHOLDER_PAGE_NUMBER = 1;

// Bounded, non-content failure categories only extractDocx() can throw.
// PARSE_FAILED covers a malformed/corrupt DOCX (an invalid zip, or a zip
// whose required OOXML parts are missing/unreadable) — mammoth/jszip do not
// reliably distinguish finer-grained malformed-input shapes in their public
// error surface, so (mirroring extract-pdf.ts's own PARSE_FAILED rationale
// for PDFs) every such failure collapses to this one coarse category rather
// than guessing at false precision. NO_EXTRACTABLE_TEXT covers a
// structurally valid DOCX that parses successfully but yields negligible
// body text (e.g. an essentially blank document) — deliberately a new,
// format-neutral name rather than reusing extract-pdf.ts's NO_TEXT_LAYER,
// since "text layer" is a PDF-specific concept (real text vs. a scanned
// image) that does not apply to DOCX, which has no image-only-page
// equivalent.
export type DocxExtractionFailureCategory = "PARSE_FAILED" | "NO_EXTRACTABLE_TEXT";

// Carries ONLY a bounded category — never the triggering mammoth/jszip
// exception, its message, or any document content. extractDocx() never lets
// any other thrown value escape uncaught.
export class DocxExtractionError extends Error {
  readonly category: DocxExtractionFailureCategory;

  constructor(category: DocxExtractionFailureCategory) {
    super(`DOCX extraction unavailable: ${category}`);
    this.name = "DocxExtractionError";
    this.category = category;
  }
}

// Mirrors extract-pdf.ts's NO_TEXT_LAYER_CHAR_THRESHOLD rationale: small
// enough that no realistic text-bearing document would fall under it, large
// enough to absorb a rare stray character mammoth may recover from an
// otherwise essentially-empty document.
const NO_TEXT_CHAR_THRESHOLD = 10;

// Upper bound on Artifact.sizeBytes (the ALREADY-KNOWN, upload-time-captured
// compressed file size — see ensure-artifact-extraction.ts, which checks
// this BEFORE downloading or parsing at all) for a DOCX artifact to be
// eligible for extraction at all. DOCX is a ZIP-based format, and
// zip/decompression-based attacks are a real, historically-exploited
// vulnerability class for DOCX-parsing libraries — mirrors extract-pdf-
// ocr.ts's MAX_OCR_PAGES precedent: a named, deliberate bound rather than
// silent processing of anything.
//
// 10 MB (compressed upload size) was chosen after considering realistic
// permit-adjacent DOCX documents (cover letters, project narratives, scope
// descriptions) — genuinely text-heavy DOCX files are typically well under
// 1 MB even with substantial content, since OOXML's XML is itself
// compressed inside the zip; 10 MB is generous headroom for a long narrative
// plus a modest amount of embedded imagery, while still bounding the
// worst-case cost of the decompression this module performs.
//
// Distinction worth being explicit about: this bounds the COMPRESSED
// (uploaded) size, not the decompressed size mammoth/jszip will actually
// materialize in memory while parsing. DEFLATE (the compression method
// used inside a DOCX zip) has a known, bounded worst-case single-stream
// compression ratio (on the order of ~1000:1 for pathological, highly
// repetitive input) — so this 10 MB compressed-size cap does bound the
// worst-case decompressed size of any single zip entry mammoth reads
// (document.xml, styles.xml, etc.), rather than leaving it fully unbounded.
// It is not an airtight guarantee against a determined, specially-crafted
// adversarial file reaching a very large (though bounded) decompressed
// size — a genuinely comprehensive defense would require a streaming,
// entry-by-entry decompressed-size guard inside the unzip step itself,
// which is additional parsing infrastructure out of scope for this commit.
// This residual risk is accepted here and called out explicitly rather than
// silently assumed away.
export const MAX_DOCX_SIZE_BYTES = 10 * 1024 * 1024;

// Parses DOCX bytes into deterministically chunked text. Never throws a raw
// mammoth/jszip exception, its message, or any value that could carry
// document content — every failure path is mapped to a DocxExtractionError
// carrying only a bounded category. Never logs anything.
//
// Reuses extract-pdf.ts's normalizePageText()/chunkPageText() verbatim (the
// same ~800-char deterministic chunking already proven for PDF/OCR output)
// rather than reimplementing chunking a third time.
//
// Runs entirely locally: mammoth.extractRawText() never fetches remote
// content and never executes macros. mammoth's optional `externalFileAccess`
// option (which, only when explicitly enabled, lets mammoth read
// *local-filesystem* linked/external images referenced by a document — see
// node_modules/mammoth/lib/docx/files.js) is left at its library default of
// `false` here (not passed at all), and even when enabled it only ever
// touches the local filesystem via Node's `fs`, never the network — so this
// call surface has no network-access capability regardless.
export async function extractDocx(bytes: Uint8Array): Promise<ExtractedDocx> {
  let rawText: string;
  try {
    const result = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    rawText = result.value;
  } catch {
    // Covers both a rejected promise (e.g. malformed OOXML parts) and a
    // synchronous throw (mammoth's zip-loading path can throw synchronously
    // for bytes that aren't a valid zip at all before ever returning a
    // promise) — a try/catch around this await catches either.
    throw new DocxExtractionError("PARSE_FAILED");
  }

  const normalized = normalizePageText(rawText);
  if (normalized.length <= NO_TEXT_CHAR_THRESHOLD) {
    throw new DocxExtractionError("NO_EXTRACTABLE_TEXT");
  }

  const page: ExtractedPage = {
    pageNumber: DOCX_PLACEHOLDER_PAGE_NUMBER,
    chunks: chunkPageText(normalized),
  };
  return { pages: [page] };
}
