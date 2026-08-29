-- CreateEnum
CREATE TYPE "ArtifactExtractionStatus" AS ENUM ('SUCCEEDED', 'UNAVAILABLE');

-- CreateEnum
CREATE TYPE "ArtifactExtractionUnavailableReason" AS ENUM ('UNSUPPORTED_MIME_TYPE', 'ENCRYPTED_OR_PASSWORD_PROTECTED', 'NO_TEXT_LAYER', 'PARSE_FAILED');

-- CreateTable
CREATE TABLE "artifact_extractions" (
    "id" TEXT NOT NULL,
    "artifactId" TEXT NOT NULL,
    "status" "ArtifactExtractionStatus" NOT NULL,
    "parserName" TEXT NOT NULL,
    "parserVersion" TEXT NOT NULL,
    "pages" JSONB,
    "unavailableReason" "ArtifactExtractionUnavailableReason",
    "extractedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "artifact_extractions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "artifact_extractions_artifactId_key" ON "artifact_extractions"("artifactId");

-- AddForeignKey
ALTER TABLE "artifact_extractions" ADD CONSTRAINT "artifact_extractions_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "artifacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
