-- CreateEnum
CREATE TYPE "ExtractionMethod" AS ENUM ('TEXT_LAYER', 'OCR');

-- AlterEnum
ALTER TYPE "ArtifactExtractionUnavailableReason" ADD VALUE 'OCR_FAILED';

-- AlterTable
ALTER TABLE "artifact_extractions" ADD COLUMN     "extractionMethod" "ExtractionMethod";
