-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ArtifactExtractionUnavailableReason" ADD VALUE 'FILE_TOO_LARGE';
ALTER TYPE "ArtifactExtractionUnavailableReason" ADD VALUE 'NO_EXTRACTABLE_TEXT';

-- AlterEnum
ALTER TYPE "ExtractionMethod" ADD VALUE 'DOCX_TEXT';
