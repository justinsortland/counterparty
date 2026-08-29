import { db } from "@/lib/db";
import { Prisma } from "@prisma/client";
import type { Artifact, ArtifactExtraction, ArtifactExtractionUnavailableReason } from "@prisma/client";
import { createWorkerAdminClient } from "@/lib/supabase/admin-worker";
import {
  extractPdf,
  PDF_PARSER_NAME,
  PDF_PARSER_VERSION,
  PdfExtractionError,
  type ExtractedPdf,
} from "@/lib/documents/extract-pdf";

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

function isCurrentParserVersion(
  row: Pick<ArtifactExtraction, "parserName" | "parserVersion">
): boolean {
  return row.parserName === PDF_PARSER_NAME && row.parserVersion === PDF_PARSER_VERSION;
}

async function persistSucceeded(
  artifactId: string,
  extracted: ExtractedPdf
): Promise<ArtifactExtraction> {
  const pages = extracted.pages as unknown as Prisma.InputJsonValue;
  return db.artifactExtraction.upsert({
    where: { artifactId },
    create: {
      artifactId,
      status: "SUCCEEDED",
      parserName: PDF_PARSER_NAME,
      parserVersion: PDF_PARSER_VERSION,
      pages,
      unavailableReason: null,
      extractedAt: new Date(),
    },
    update: {
      status: "SUCCEEDED",
      parserName: PDF_PARSER_NAME,
      parserVersion: PDF_PARSER_VERSION,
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
      unavailableReason: reason,
      extractedAt: new Date(),
    },
    update: {
      status: "UNAVAILABLE",
      parserName,
      parserVersion,
      pages: Prisma.DbNull,
      unavailableReason: reason,
      extractedAt: new Date(),
    },
  });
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
//   - Existing row whose parserName/parserVersion already match the CURRENT
//     parser constants (regardless of whether it's SUCCEEDED or
//     UNAVAILABLE): reused as-is, no download/parse.
//   - Existing row with a stale parserVersion: re-attempted the same way as
//     "no existing row" above (a non-PDF artifact's mimeType never changes,
//     so this still short-circuits without downloading), and the result
//     replaces the existing row.
//
// Only PDF-content-extraction failures (extract-pdf.ts's PdfExtractionError)
// are handled internally and persisted as UNAVAILABLE. Any other unexpected
// error (e.g. a storage download failure, a DB error) propagates — callers
// (see lib/jobs/process-review-job.ts) are responsible for catching that
// per-artifact so one bad artifact never fails the whole ReviewJob.
//
// Never logs anything — no extracted text, no raw errors, no storage paths.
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
    return persistSucceeded(artifact.id, extracted);
  } catch (error) {
    if (error instanceof PdfExtractionError) {
      return persistUnavailable(artifact.id, error.category, PDF_PARSER_NAME, PDF_PARSER_VERSION);
    }
    throw error;
  }
}
