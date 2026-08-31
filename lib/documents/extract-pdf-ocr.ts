// Standalone OCR extraction spike (compatibility spike — see approved
// ticket). NOT wired into ensure-artifact-extraction.ts, the worker, or any
// production path in this commit. Pure module: takes PDF bytes in, returns
// structured pages out. No Prisma, no Supabase, no Artifact/ReviewJob types,
// no Anthropic. Never logs anything, including OCR'd text — mirrors
// extract-pdf.ts's logging/error-shape conventions so this module can be
// wired in later with a consistent contract.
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
// extract-pdf.ts, for when this is later persisted as an
// ArtifactExtraction.parserName/parserVersion pair. Not read/written by any
// production code in this commit.
// ---------------------------------------------------------------------------
export const OCR_ENGINE_NAME = "tesseract.js";
const TESSERACT_JS_VERSION = "7.0.0";
const OCR_ALGORITHM_VERSION = 1;
export const OCR_PARSER_VERSION = `${TESSERACT_JS_VERSION}+ocr${OCR_ALGORITHM_VERSION}`;

// Fixed pdfjs-dist viewport scale (output pixels per PDF point, i.e.
// multiples of the PDF's native 72 DPI) applied to every page before OCR.
// 2x (~144 effective DPI) was verified empirically against this module's own
// synthetic fixture (see __tests__/ocr-fixtures.ts) to reliably recover
// short runs of body text; a fixed constant is intentional for this slice —
// no adaptive per-document resolution.
const RENDER_SCALE = 2;

// Bounded, non-content failure categories — mirrors PdfExtractionError's
// shape in extract-pdf.ts. Never carries the triggering exception, its
// message, or any document/OCR content.
export type OcrExtractionFailureCategory =
  | "PARSE_FAILED"
  | "RASTERIZATION_FAILED"
  | "OCR_ENGINE_FAILED";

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

// Parses PDF bytes, rasterizes each page with pdfjs-dist + @napi-rs/canvas,
// and OCRs the resulting bitmap with a local, English-only tesseract.js
// worker (OEM.LSTM_ONLY — see Tesseract.OEM). Output shape matches
// extract-pdf.ts's ExtractedPdf/ExtractedPage/ExtractedChunk exactly, reusing
// its exported normalizePageText()/chunkPageText() rather than reimplementing
// chunking. Never throws a raw pdfjs-dist/tesseract.js exception — every
// failure path maps to an OcrExtractionError carrying only a bounded
// category. Never logs anything, including recognized text.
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

    return { pages };
  } catch (error) {
    if (error instanceof OcrExtractionError) {
      throw error;
    }
    throw new OcrExtractionError("PARSE_FAILED");
  } finally {
    await worker?.terminate().catch(() => {});
    await doc?.destroy().catch(() => {});
  }
}
