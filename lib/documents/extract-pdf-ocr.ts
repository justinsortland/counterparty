// OCR extraction fallback, invoked by ensure-artifact-extraction.ts when
// native text-layer extraction (extract-pdf.ts) reports NO_TEXT_LAYER. Pure
// module: takes PDF bytes in, returns structured pages out. No Prisma, no
// Supabase, no Artifact/ReviewJob types, no Anthropic. Never logs anything,
// including OCR'd text — mirrors extract-pdf.ts's logging/error-shape
// conventions for a consistent contract.
//
// No "server-only" import, for the same reason as extract-pdf.ts: this must
// stay loadable from the plain `tsx`-executed worker process.
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas } from "@napi-rs/canvas";
import Tesseract from "tesseract.js";
import path from "node:path";
import { createRequire } from "node:module";
import {
  chunkPageText,
  normalizePageText,
  type ExtractedPage,
  type ExtractedPdf,
} from "./extract-pdf";

// ---------------------------------------------------------------------------
// Engine identity — mirrors PDF_PARSER_NAME/PDF_PARSER_VERSION's shape in
// extract-pdf.ts, persisted as ArtifactExtraction.parserName/parserVersion
// by ensure-artifact-extraction.ts for OCR-produced rows. The name and
// version are compound (rasterizer + OCR engine) because this module uses
// BOTH pdfjs-dist (rasterization, via getDocument/page.render below) and
// tesseract.js (recognition) — either one changing in a way that would
// materially change previously-persisted output should invalidate cached
// OCR rows via the same parserName/parserVersion equality check
// ensure-artifact-extraction.ts already uses for text-layer extraction.
// Bump OCR_ALGORITHM_VERSION whenever chunking/threshold/render-scale/page-
// cap logic below changes materially; keep PDFJS_DIST_VERSION and
// TESSERACT_JS_VERSION in sync with the installed dependency versions.
// ---------------------------------------------------------------------------
export const OCR_ENGINE_NAME = "pdfjs-dist+tesseract.js";
const PDFJS_DIST_VERSION = "5.4.624";
const TESSERACT_JS_VERSION = "7.0.0";
const OCR_ALGORITHM_VERSION = 2;
export const OCR_PARSER_VERSION = `${PDFJS_DIST_VERSION}+${TESSERACT_JS_VERSION}+ocr${OCR_ALGORITHM_VERSION}`;

// Fixed pdfjs-dist viewport scale (output pixels per PDF point, i.e.
// multiples of the PDF's native 72 DPI) applied to every page before OCR.
// 2x (~144 effective DPI) was verified empirically against this module's own
// synthetic fixture (see __tests__/ocr-fixtures.ts) to reliably recover
// short runs of body text; a fixed constant is intentional for this slice —
// no adaptive per-document resolution.
const RENDER_SCALE = 2;

// Resource bound: the single-concurrency review worker (lib/jobs/review-
// worker.ts) awaits one processReviewJob() call — and therefore one
// ensureArtifactExtraction() call — to completion before claiming the next
// job, so an unbounded OCR run on a very large scanned PDF (e.g. 200+ pages)
// could tie up the worker for an unreasonable duration. Commit 1 measured
// roughly 1-2s/page OCR runtime in a Linux container; at a conservative 2s/
// page, 150 pages is ~5 minutes worst case — comfortably inside the 45-
// minute stale-RUNNING-job recovery threshold (lib/jobs/review-jobs.ts) and
// a generous bound for realistic scanned permit-set page counts, while still
// bounding the worst case. A document whose page count exceeds this bound is
// rejected outright (OcrExtractionError("PAGE_LIMIT_EXCEEDED"), checked via
// the PDF document proxy's cheap numPages before any page is rasterized or
// OCR'd) — never silently OCR'd for only its first MAX_OCR_PAGES pages and
// presented as a complete result. A document with exactly MAX_OCR_PAGES
// pages remains fully eligible for normal processing (only documents
// strictly OVER the bound are rejected). A simple constant, not a scaling/
// queueing subsystem.
export const MAX_OCR_PAGES = 150;

// Mirrors extract-pdf.ts's NO_TEXT_LAYER_CHAR_THRESHOLD rationale: small
// enough that no realistic text-bearing page would fall under it, large
// enough to absorb rare stray/noise characters tesseract.js may recognize
// from an otherwise blank or non-text scanned page.
const OCR_NO_TEXT_CHAR_THRESHOLD = 10;

// Bounded, non-content failure categories — mirrors PdfExtractionError's
// shape in extract-pdf.ts. Never carries the triggering exception, its
// message, or any document/OCR content.
//
// NO_TEXT_RECOVERED is distinct from the other three: it means OCR ran to
// completion without error but the recognized text across all pages was
// negligible — mirrors extract-pdf.ts's own NO_TEXT_LAYER threshold check,
// not a process failure. PAGE_LIMIT_EXCEEDED is distinct again: it means OCR
// never ran at all — the document's page count (read cheaply from the PDF
// document proxy, no rasterization/recognition involved) exceeded
// MAX_OCR_PAGES, so the expensive per-page loop below was never entered.
export type OcrExtractionFailureCategory =
  | "PARSE_FAILED"
  | "RASTERIZATION_FAILED"
  | "OCR_ENGINE_FAILED"
  | "NO_TEXT_RECOVERED"
  | "PAGE_LIMIT_EXCEEDED";

export class OcrExtractionError extends Error {
  readonly category: OcrExtractionFailureCategory;

  constructor(category: OcrExtractionFailureCategory) {
    super(`OCR extraction unavailable: ${category}`);
    this.name = "OcrExtractionError";
    this.category = category;
  }
}

const require = createRequire(import.meta.url);

// Local, npm-vendored English language data — @tesseract.js-data/eng ships
// the exact "4.0.0_best_int" LSTM traineddata that tesseract.js would
// otherwise fetch from jsdelivr's CDN at runtime by default. Passing an
// explicit local `langPath` (a filesystem directory, not a URL) makes
// tesseract.js read it from disk instead — see
// node_modules/tesseract.js/src/worker-script/index.js's loadLanguage(),
// which only falls back to the CDN when `langPath` is left undefined.
// Resolved once per extractPdfWithOcr() call, not cached at module scope, to
// keep this module free of first-call-order state.
function englishLangPath(): string {
  return path.join(
    path.dirname(require.resolve("@tesseract.js-data/eng/package.json")),
    "4.0.0_best_int"
  );
}

type LoadedPdfDocument = Awaited<ReturnType<typeof getDocument>["promise"]>;
type OcrWorker = Awaited<ReturnType<typeof Tesseract.createWorker>>;

// Parses PDF bytes, rejects outright (OcrExtractionError("PAGE_LIMIT_
// EXCEEDED")) if the document's page count exceeds MAX_OCR_PAGES, and
// otherwise rasterizes every page with pdfjs-dist + @napi-rs/canvas and OCRs
// each resulting bitmap with a local, English-only tesseract.js worker
// (OEM.LSTM_ONLY — see Tesseract.OEM). Output shape matches extract-pdf.ts's
// ExtractedPdf/ExtractedPage/ExtractedChunk exactly, reusing its exported
// normalizePageText()/chunkPageText() rather than reimplementing chunking.
// Throws OcrExtractionError("NO_TEXT_RECOVERED") if the total recognized
// text across all pages is negligible. Never throws a raw pdfjs-dist/
// tesseract.js exception — every failure path maps to an OcrExtractionError
// carrying only a bounded category. Never logs anything, including
// recognized text.
export async function extractPdfWithOcr(bytes: Uint8Array): Promise<ExtractedPdf> {
  let doc: LoadedPdfDocument | undefined;
  let worker: OcrWorker | undefined;

  try {
    try {
      doc = await getDocument({
        data: bytes,
        verbosity: 0,
        isEvalSupported: false,
      }).promise;
    } catch {
      throw new OcrExtractionError("PARSE_FAILED");
    }

    // Cheap, rasterization/recognition-free check — doc.numPages is already
    // known from parsing the PDF structure above. Checked BEFORE creating
    // the (comparatively expensive to spin up) tesseract.js worker and
    // before the per-page OCR loop, so an oversized document is rejected
    // without doing any OCR work at all, not after processing the first
    // MAX_OCR_PAGES pages and discarding that work.
    if (doc.numPages > MAX_OCR_PAGES) {
      throw new OcrExtractionError("PAGE_LIMIT_EXCEEDED");
    }

    try {
      worker = await Tesseract.createWorker("eng", Tesseract.OEM.LSTM_ONLY, {
        langPath: englishLangPath(),
        cacheMethod: "none",
        logger: () => {},
      });
    } catch {
      throw new OcrExtractionError("OCR_ENGINE_FAILED");
    }

    const pages: ExtractedPage[] = [];

    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      let png: Buffer;
      try {
        const page = await doc.getPage(pageNumber);
        const viewport = page.getViewport({ scale: RENDER_SCALE });
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        const context = canvas.getContext("2d");
        await page.render({
          canvas: canvas as unknown as HTMLCanvasElement,
          canvasContext: context as unknown as CanvasRenderingContext2D,
          viewport,
        }).promise;
        png = await canvas.encode("png");
      } catch {
        throw new OcrExtractionError("RASTERIZATION_FAILED");
      }

      let text: string;
      try {
        const { data } = await worker.recognize(png);
        text = data.text;
      } catch {
        throw new OcrExtractionError("OCR_ENGINE_FAILED");
      }

      pages.push({ pageNumber, chunks: chunkPageText(normalizePageText(text)) });
    }

    const totalChars = pages.reduce(
      (sum, page) => sum + page.chunks.reduce((pageSum, chunk) => pageSum + chunk.text.length, 0),
      0
    );
    if (totalChars <= OCR_NO_TEXT_CHAR_THRESHOLD) {
      throw new OcrExtractionError("NO_TEXT_RECOVERED");
    }

    return { pages };
  } catch (error) {
    if (error instanceof OcrExtractionError) {
      throw error;
    }
    // Reachable only for a genuinely unexpected/unclassified failure that
    // escaped every narrower try/catch above (each of which already maps
    // its own failure to a specific OcrExtractionError category, including
    // getDocument() itself — the only place a structurally-broken PDF can
    // legitimately produce PARSE_FAILED). By the time execution reaches
    // here, native extraction already established NO_TEXT_LAYER and this
    // module's own getDocument() call already succeeded, so the PDF itself
    // parsed fine — PARSE_FAILED would misleadingly suggest otherwise.
    // OCR_ENGINE_FAILED (mapped to the OCR_FAILED unavailable-reason by
    // ensure-artifact-extraction.ts) honestly represents "something broke
    // inside the OCR pipeline" without guessing at a false level of
    // precision.
    throw new OcrExtractionError("OCR_ENGINE_FAILED");
  } finally {
    await worker?.terminate().catch(() => {});
    await doc?.destroy().catch(() => {});
  }
}
