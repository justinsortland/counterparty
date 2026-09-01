import { db } from "@/lib/db";
import { Prisma } from "@prisma/client";
import type {
  Artifact,
  ArtifactExtraction,
  ArtifactExtractionUnavailableReason,
  ExtractionMethod,
} from "@prisma/client";
import { createWorkerAdminClient } from "@/lib/supabase/admin-worker";
import {
  extractPdf,
  PDF_PARSER_NAME,
  PDF_PARSER_VERSION,
  PdfExtractionError,
  type ExtractedPdf,
} from "@/lib/documents/extract-pdf";
import {
  extractPdfWithOcr,
  OCR_ENGINE_NAME,
  OCR_PARSER_VERSION,
  OcrExtractionError,
  type OcrExtractionFailureCategory,
} from "@/lib/documents/extract-pdf-ocr";
import {
  extractDocx,
  DOCX_PARSER_NAME,
  DOCX_PARSER_VERSION,
  DocxExtractionError,
  MAX_DOCX_SIZE_BYTES,
  type DocxExtractionFailureCategory,
} from "@/lib/documents/extract-docx";

// Must match lib/actions/artifact.ts's BUCKET constant (the bucket artifacts
// are uploaded into). Duplicated rather than imported: lib/actions/
// artifact.ts is a "use server" Next.js server-action module that
// transitively pulls in request-scoped/Next-only code (next/navigation,
// cookie-based Supabase client) unsafe to load from the worker process —
// see lib/supabase/admin-worker.ts for the same constraint.
const BUCKET = "artifacts";

// The two MIME types this phase attempts content extraction for. Both match
// what lib/actions/artifact.ts's uploadArtifact() actually stores in
// Artifact.mimeType (`file.type || "application/octet-stream"`, no upload-
// time validation, and the browser-supplied `file.type` reliably reports the
// modern DOCX MIME type for `.docx` uploads — no filename-extension
// fallback is used here) — so any other stored value, including the
// "application/octet-stream" fallback, is treated as unsupported here.
const PDF_MIME_TYPE = "application/pdf";
const DOCX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export type ArtifactForExtraction = Pick<Artifact, "id" | "mimeType" | "storagePath" | "sizeBytes">;

// A row produced entirely by native text-layer extraction (success or a
// non-OCR-eligible failure — UNSUPPORTED_MIME_TYPE, ENCRYPTED_OR_PASSWORD_
// PROTECTED, PARSE_FAILED) uses this identity. OCR was never invoked for
// these, so only PDF_PARSER_VERSION changing should invalidate them.
const TEXT_LAYER_IDENTITY = { parserName: PDF_PARSER_NAME, parserVersion: PDF_PARSER_VERSION };

// A row where OCR successfully produced the extraction uses this identity —
// only OCR_PARSER_VERSION changing should invalidate it (native extraction
// already failed with NO_TEXT_LAYER for this artifact, and re-checking that
// on every OCR-pipeline-version bump isn't necessary for correctness: OCR
// already produced usable content).
const OCR_IDENTITY = { parserName: OCR_ENGINE_NAME, parserVersion: OCR_PARSER_VERSION };

// A row where native extraction reported NO_TEXT_LAYER and the OCR fallback
// was invoked but did NOT produce a usable result (no text recovered, or the
// OCR pipeline itself failed) uses this compound identity — encoding BOTH
// PDF_PARSER_VERSION and OCR_PARSER_VERSION, since either implementation
// changing later should re-open this still-unresolved artifact for
// re-extraction (e.g. a native-parser fix might now find a text layer, or an
// OCR-pipeline fix might now recover text).
const OCR_FALLBACK_IDENTITY = {
  parserName: `${PDF_PARSER_NAME}+${OCR_ENGINE_NAME}`,
  parserVersion: `${PDF_PARSER_VERSION}+${OCR_PARSER_VERSION}`,
};

// A DOCX row (SUCCEEDED, or any of DOCX's own UNAVAILABLE reasons — see
// mapDocxFailureToUnavailableReason and the FILE_TOO_LARGE precheck below)
// uses this identity. Unlike PDF, DOCX extraction in this commit has no
// fallback chain (no OCR-equivalent second attempt), so a single identity —
// mirroring TEXT_LAYER_IDENTITY's role for PDF's own non-OCR-eligible
// outcomes — covers every DOCX outcome. Only DOCX_PARSER_VERSION changing
// should invalidate a cached DOCX row.
const DOCX_IDENTITY = { parserName: DOCX_PARSER_NAME, parserVersion: DOCX_PARSER_VERSION };

// A row's stored (parserName, parserVersion) pair is "current" if it matches
// ANY of the four valid current identities above — which one is relevant
// depends on which path produced the row, but a straight membership check
// against all four is sufficient and keeps this a single staleness-check
// mechanism (no per-method branching) shared by every row type.
//
// One deliberate exception: a NO_TEXT_LAYER row stored under the plain
// TEXT_LAYER_IDENTITY is treated as stale even though that identity string
// itself is current. TEXT_LAYER_IDENTITY means "only native text-layer
// extraction was attempted" — for every OTHER unavailableReason produced
// under that identity (UNSUPPORTED_MIME_TYPE, ENCRYPTED_OR_PASSWORD_
// PROTECTED, PARSE_FAILED) that's an accurate, still-current description of
// what was tried. But since the OCR fallback shipped, NO_TEXT_LAYER can no
// longer legitimately be produced under TEXT_LAYER_IDENTITY going forward —
// ensureArtifactExtraction() below always follows a native NO_TEXT_LAYER
// result with the OCR fallback, persisting either OCR_IDENTITY (success) or
// OCR_FALLBACK_IDENTITY (still no text / OCR failure / page limit
// exceeded). So a NO_TEXT_LAYER row under plain TEXT_LAYER_IDENTITY can only
// be a historical row from before the OCR fallback existed — one that was
// never actually attempted with OCR. Treating it as stale here (rather than
// as a reusable, current negative result) is what makes such rows naturally
// re-enter the current pipeline the next time a review is requested for
// that artifact, with no separate backfill/migration/batch job.
function isCurrentParserVersion(
  row: Pick<ArtifactExtraction, "parserName" | "parserVersion" | "status" | "unavailableReason">
): boolean {
  const matchesKnownIdentity = [
    TEXT_LAYER_IDENTITY,
    OCR_IDENTITY,
    OCR_FALLBACK_IDENTITY,
    DOCX_IDENTITY,
  ].some(
    (identity) => row.parserName === identity.parserName && row.parserVersion === identity.parserVersion
  );
  if (!matchesKnownIdentity) {
    return false;
  }

  const isHistoricalPreOcrNoTextLayer =
    row.status === "UNAVAILABLE" &&
    row.unavailableReason === "NO_TEXT_LAYER" &&
    row.parserName === TEXT_LAYER_IDENTITY.parserName &&
    row.parserVersion === TEXT_LAYER_IDENTITY.parserVersion;

  return !isHistoricalPreOcrNoTextLayer;
}

async function persistSucceeded(
  artifactId: string,
  extracted: ExtractedPdf,
  method: ExtractionMethod,
  parserName: string,
  parserVersion: string
): Promise<ArtifactExtraction> {
  const pages = extracted.pages as unknown as Prisma.InputJsonValue;
  return db.artifactExtraction.upsert({
    where: { artifactId },
    create: {
      artifactId,
      status: "SUCCEEDED",
      parserName,
      parserVersion,
      extractionMethod: method,
      pages,
      unavailableReason: null,
      extractedAt: new Date(),
    },
    update: {
      status: "SUCCEEDED",
      parserName,
      parserVersion,
      extractionMethod: method,
      pages,
      unavailableReason: null,
      extractedAt: new Date(),
    },
  });
}

async function persistUnavailable(
  artifactId: string,
  reason: ArtifactExtractionUnavailableReason,
  parserName: string,
  parserVersion: string
): Promise<ArtifactExtraction> {
  return db.artifactExtraction.upsert({
    where: { artifactId },
    create: {
      artifactId,
      status: "UNAVAILABLE",
      parserName,
      parserVersion,
      extractionMethod: null,
      unavailableReason: reason,
      extractedAt: new Date(),
    },
    update: {
      status: "UNAVAILABLE",
      parserName,
      parserVersion,
      extractionMethod: null,
      pages: Prisma.DbNull,
      unavailableReason: reason,
      extractedAt: new Date(),
    },
  });
}

// Maps an OCR-fallback failure (extract-pdf-ocr.ts's OcrExtractionError
// category) onto the existing ArtifactExtractionUnavailableReason enum.
// NO_TEXT_RECOVERED and PARSE_FAILED are honestly represented by existing
// values (the end-user-facing meaning — "no usable text could be extracted"
// / "the document could not be parsed" — is the same regardless of which
// method attempted it). RASTERIZATION_FAILED and OCR_ENGINE_FAILED are
// genuinely different situations (the OCR pipeline itself broke, rather than
// completing and finding nothing), so both map to the separately-added
// OCR_FAILED reason — collapsing them into NO_TEXT_LAYER would hide a
// systemic OCR-pipeline problem behind what looks like an ordinary
// no-text-layer document. PAGE_LIMIT_EXCEEDED is yet another distinct
// situation — OCR was never attempted at all because the document's page
// count exceeded MAX_OCR_PAGES — so it maps to its own OCR_PAGE_LIMIT_
// EXCEEDED reason rather than being folded into OCR_FAILED (which would
// misleadingly suggest the OCR pipeline itself broke) or NO_TEXT_LAYER
// (which would misleadingly suggest OCR ran and found nothing).
function mapOcrFailureToUnavailableReason(
  category: OcrExtractionFailureCategory
): ArtifactExtractionUnavailableReason {
  switch (category) {
    case "NO_TEXT_RECOVERED":
      return "NO_TEXT_LAYER";
    case "PARSE_FAILED":
      return "PARSE_FAILED";
    case "RASTERIZATION_FAILED":
    case "OCR_ENGINE_FAILED":
      return "OCR_FAILED";
    case "PAGE_LIMIT_EXCEEDED":
      return "OCR_PAGE_LIMIT_EXCEEDED";
  }
}

// Maps a DocxExtractionError category (extract-docx.ts) onto the existing
// ArtifactExtractionUnavailableReason enum. Both existing values are reused
// as-is (no new enum values needed for these two categories — see extract-
// docx.ts's own DocxExtractionFailureCategory doc comment for why
// PARSE_FAILED is an honest fit for a malformed DOCX and why
// NO_EXTRACTABLE_TEXT, not NO_TEXT_LAYER, is used for an empty one).
function mapDocxFailureToUnavailableReason(
  category: DocxExtractionFailureCategory
): ArtifactExtractionUnavailableReason {
  switch (category) {
    case "PARSE_FAILED":
      return "PARSE_FAILED";
    case "NO_EXTRACTABLE_TEXT":
      return "NO_EXTRACTABLE_TEXT";
  }
}

// Handles a DOCX artifact end-to-end: a FILE_TOO_LARGE precheck against the
// already-known Artifact.sizeBytes (no download at all for an oversized
// file — see extract-docx.ts's MAX_DOCX_SIZE_BYTES doc comment), then
// download + parse + persist. Mirrors the PDF path's shape but has no OCR-
// style fallback chain: a DocxExtractionError of either category is
// persisted as UNAVAILABLE directly, never retried on the same call, and
// never left as a partial/truncated SUCCEEDED result.
async function ensureDocxExtraction(artifact: ArtifactForExtraction): Promise<ArtifactExtraction> {
  if (artifact.sizeBytes > MAX_DOCX_SIZE_BYTES) {
    return persistUnavailable(artifact.id, "FILE_TOO_LARGE", DOCX_PARSER_NAME, DOCX_PARSER_VERSION);
  }

  const bytes = await downloadArtifactBytes(artifact.storagePath);

  try {
    const extracted = await extractDocx(bytes);
    return persistSucceeded(artifact.id, extracted, "DOCX_TEXT", DOCX_PARSER_NAME, DOCX_PARSER_VERSION);
  } catch (error) {
    if (!(error instanceof DocxExtractionError)) {
      throw error;
    }
    return persistUnavailable(
      artifact.id,
      mapDocxFailureToUnavailableReason(error.category),
      DOCX_PARSER_NAME,
      DOCX_PARSER_VERSION
    );
  }
}

// Downloads artifact bytes from Supabase Storage. Throws a bounded, generic
// Error on failure — deliberately never includes the raw Supabase error
// message, storagePath, or filename (see security requirements in the
// approved ticket: no storage objects/signed URLs/user-controlled strings
// logged or embedded in errors from this module).
async function downloadArtifactBytes(storagePath: string): Promise<Uint8Array> {
  const supabase = createWorkerAdminClient();
  const { data, error } = await supabase.storage.from(BUCKET).download(storagePath);
  if (error || !data) {
    throw new Error("Artifact storage download failed");
  }
  const arrayBuffer = await data.arrayBuffer();
  return new Uint8Array(arrayBuffer);
}

// Ensures a cached ArtifactExtraction row exists for `artifact`, extracting
// content only when necessary:
//   - No existing row: for a PDF artifact, download + extract now (see the
//     OCR fallback note below). For a DOCX artifact, see
//     ensureDocxExtraction() — a FILE_TOO_LARGE precheck against
//     Artifact.sizeBytes, then download + extract. For any other artifact,
//     persist UNSUPPORTED_MIME_TYPE WITHOUT downloading or parsing (cheap
//     short-circuit).
//   - Existing row whose parserName/parserVersion already match a CURRENT
//     identity (see isCurrentParserVersion — text-layer-only, OCR-only,
//     OCR-fallback, or DOCX, regardless of whether the row is SUCCEEDED or
//     UNAVAILABLE): reused as-is, no download/parse/OCR. The one exception
//     is a NO_TEXT_LAYER row stored under the plain text-layer-only
//     identity — see isCurrentParserVersion's own comment — which is always
//     treated as stale, since the OCR fallback below means that combination
//     can now only be produced by a pre-OCR-era row that was never actually
//     attempted with OCR.
//   - Existing row with a stale identity: re-attempted the same way as
//     "no existing row" above (a non-PDF artifact's mimeType never changes,
//     so this still short-circuits without downloading), and the result
//     replaces the existing row.
//
// OCR fallback: if native extractPdf() throws PdfExtractionError with
// category NO_TEXT_LAYER specifically (no other category), extractPdfWithOcr
// is called on the SAME already-downloaded bytes (no second Storage round
// trip) within this same call. OCR success persists SUCCEEDED with
// extractionMethod OCR; an OCR-side OcrExtractionError persists UNAVAILABLE
// (see mapOcrFailureToUnavailableReason) rather than throwing. A successful
// native extraction never invokes OCR at all — no import-time or call-time
// OCR cost for ordinary text-layer PDFs.
//
// Byte-ownership note: pdfjs-dist's getDocument() detaches/transfers its
// input ArrayBuffer as a side effect of parsing — a real pdfjs-dist
// constraint, not something this module works around by copying eagerly.
// Each real getDocument() call below must therefore receive its own,
// never-before-parsed buffer. `bytes` (the original downloaded buffer) is
// reserved untouched for the possible OCR fallback below; extractPdf() is
// given a fresh in-memory copy (`bytes.slice()`) instead, since it always
// runs first and would otherwise detach the only buffer OCR needs. No second
// Storage download — this is a pure in-memory copy of already-downloaded
// bytes.
//
// Only PDF-content-extraction failures (extract-pdf.ts's PdfExtractionError,
// and — solely within the NO_TEXT_LAYER fallback above — extract-pdf-ocr.ts's
// OcrExtractionError) and DOCX-content-extraction failures (extract-docx.ts's
// DocxExtractionError, handled inside ensureDocxExtraction() above) are
// handled internally and persisted as UNAVAILABLE. Any other unexpected
// error (e.g. a storage download failure, a DB error) propagates — callers
// (see lib/jobs/process-review-job.ts) are responsible for catching that
// per-artifact so one bad artifact never fails the whole ReviewJob.
//
// Never logs anything — no extracted/OCR'd text, no raw errors, no storage
// paths.
export async function ensureArtifactExtraction(
  artifact: ArtifactForExtraction
): Promise<ArtifactExtraction> {
  const existing = await db.artifactExtraction.findUnique({
    where: { artifactId: artifact.id },
  });

  if (existing && isCurrentParserVersion(existing)) {
    return existing;
  }

  if (artifact.mimeType === DOCX_MIME_TYPE) {
    return ensureDocxExtraction(artifact);
  }

  if (artifact.mimeType !== PDF_MIME_TYPE) {
    return persistUnavailable(
      artifact.id,
      "UNSUPPORTED_MIME_TYPE",
      PDF_PARSER_NAME,
      PDF_PARSER_VERSION
    );
  }

  const bytes = await downloadArtifactBytes(artifact.storagePath);

  try {
    // A copy, not `bytes` itself — see the byte-ownership note above.
    // extractPdf() (via pdfjs-dist's getDocument()) detaches this buffer as
    // a side effect, so `bytes` itself must stay untouched for the OCR
    // fallback below.
    const extracted = await extractPdf(bytes.slice());
    return persistSucceeded(artifact.id, extracted, "TEXT_LAYER", PDF_PARSER_NAME, PDF_PARSER_VERSION);
  } catch (error) {
    if (!(error instanceof PdfExtractionError)) {
      throw error;
    }

    if (error.category !== "NO_TEXT_LAYER") {
      return persistUnavailable(artifact.id, error.category, PDF_PARSER_NAME, PDF_PARSER_VERSION);
    }

    try {
      // The original, still-untouched `bytes` — never previously passed to
      // pdfjs-dist's getDocument(), since extractPdf() above was given a
      // copy instead. See the byte-ownership note above.
      const ocrExtracted = await extractPdfWithOcr(bytes);
      return persistSucceeded(artifact.id, ocrExtracted, "OCR", OCR_ENGINE_NAME, OCR_PARSER_VERSION);
    } catch (ocrError) {
      if (!(ocrError instanceof OcrExtractionError)) {
        throw ocrError;
      }
      return persistUnavailable(
        artifact.id,
        mapOcrFailureToUnavailableReason(ocrError.category),
        OCR_FALLBACK_IDENTITY.parserName,
        OCR_FALLBACK_IDENTITY.parserVersion
      );
    }
  }
}
