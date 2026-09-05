-- CreateTable
CREATE TABLE "submission_applicability_facts" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "factKey" TEXT NOT NULL,
    "factValue" TEXT NOT NULL,
    "source" TEXT NOT NULL,

    CONSTRAINT "submission_applicability_facts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "submission_applicability_facts_submissionId_idx" ON "submission_applicability_facts"("submissionId");

-- CreateIndex
CREATE UNIQUE INDEX "submission_applicability_facts_submissionId_factKey_key" ON "submission_applicability_facts"("submissionId", "factKey");

-- AddForeignKey
ALTER TABLE "submission_applicability_facts" ADD CONSTRAINT "submission_applicability_facts_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "submissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
