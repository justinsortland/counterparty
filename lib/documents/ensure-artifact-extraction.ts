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

// Must match lib/actions/artifact.ts's BUCKET constant (the bucket artifacts
// are uploaded into). Duplicated rather than imported: lib/actions/
// artifact.ts is a "use server" Next.js server-action module that
// transitively pulls in request-scoped/Next-only code (next/navigation,
// cookie-based Supabase client) unsafe to load from the worker process —
// see lib/supabase/admin-worker.ts for the same constraint.
const BUCKET = "artifacts";

// The only MIME type this phase attempts content extraction for. Matches
// what lib/actions/artifact.ts's uploadArtifact() actually stores in
// Artifact.mimeType (`file.type || "application/octet-stream"`, no upload-
// time validation) — so any other stored value, including the
// "application/octet-stream" fallback, is treated as unsupported here.
const PDF_MIME_TYPE = "application/pdf";

export type ArtifactForExtraction = Pick<Artifact, "id" | "mimeType" | "storagePath">;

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

// A row's stored (parserName, parserVersion) pair is "current" if it matches
// ANY of the three valid current identities above — which one is relevant
// depends on which path produced the row, but a straight membership check
// against all three is sufficient and keeps this a single staleness-check
// mechanism (no per-method branching) shared by every row type.
function isCurrentParserVersion(
  row: Pick<ArtifactExtraction, "parserName" | "parserVersion">
): boolean {
  return [TEXT_LAYER_IDENTITY, OCR_IDENTITY, OCR_FALLBACK_IDENTITY].some(
    (identity) => row.parserName === identity.parserName && row.parserVersion === identity.parserVersion
  );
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
// no-text-layer document.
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
//   - No existing row: for a PDF artifact, download + extract now. For a
//     non-PDF artifact, persist UNSUPPORTED_MIME_TYPE WITHOUT downloading or
//     parsing (cheap short-circuit).
//   - Existing row whose parserName/parserVersion already match a CURRENT
//     identity (see isCurrentParserVersion — text-layer-only, OCR-only, or
//     OCR-fallback, regardless of whether the row is SUCCEEDED or
//     UNAVAILABLE): reused as-is, no download/parse/OCR.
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
// Only PDF-content-extraction failures (extract-pdf.ts's PdfExtractionError,
// and — solely within the NO_TEXT_LAYER fallback above — extract-pdf-ocr.ts's
// OcrExtractionError) are handled internally and persisted as UNAVAILABLE.
// Any other unexpected error (e.g. a storage download failure, a DB error)
// propagates — callers (see lib/jobs/process-review-job.ts) are responsible
// for catching that per-artifact so one bad artifact never fails the whole
// ReviewJob.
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
    const extracted = await extractPdf(bytes);
    return persistSucceeded(artifact.id, extracted, "TEXT_LAYER", PDF_PARSER_NAME, PDF_PARSER_VERSION);
  } catch (error) {
    if (!(error instanceof PdfExtractionError)) {
      throw error;
    }

    if (error.category !== "NO_TEXT_LAYER") {
      return persistUnavailable(artifact.id, error.category, PDF_PARSER_NAME, PDF_PARSER_VERSION);
    }

    try {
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
