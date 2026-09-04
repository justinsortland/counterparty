-- CreateEnum
CREATE TYPE "RulePackLayer" AS ENUM ('STATE', 'LOCAL');

-- CreateTable
CREATE TABLE "review_rule_packs" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "rulePackId" TEXT NOT NULL,
    "rulePackVersion" TEXT NOT NULL,
    "jurisdictionId" TEXT,
    "layer" "RulePackLayer" NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "review_rule_packs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "review_rule_packs_reviewId_idx" ON "review_rule_packs"("reviewId");

-- CreateIndex
CREATE UNIQUE INDEX "review_rule_packs_reviewId_rulePackId_key" ON "review_rule_packs"("reviewId", "rulePackId");

-- CreateIndex
CREATE UNIQUE INDEX "review_rule_packs_reviewId_position_key" ON "review_rule_packs"("reviewId", "position");

-- AddForeignKey
ALTER TABLE "review_rule_packs" ADD CONSTRAINT "review_rule_packs_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Historical backfill: exactly one ReviewRulePack row for every Review whose
-- legacy rulePackId/rulePackVersion are BOTH non-null — layer STATE,
-- position 0, jurisdictionId null (that legacy field pair was always
-- populated via selectRulePack()'s free-text isCaliforniaJurisdiction()
-- path, never the trusted canonical AHJ resolver, so recording a canonical
-- jurisdictionId here would misattribute the selection). Reviews where
-- either legacy field is null (including both-null) receive zero rows —
-- deliberately not inferred/manufactured from any other source. "id" uses
-- gen_random_uuid()::text (built into Postgres core since v13, no extension
-- required) since Prisma's cuid() default cannot be generated from raw SQL
-- and no existing migration in this repo has needed to backfill a
-- cuid-defaulted column; a fresh UUID satisfies the column's plain TEXT type
-- and this row's own @@unique constraints without colliding with any
-- previously-generated cuid.
INSERT INTO "review_rule_packs" ("id", "reviewId", "rulePackId", "rulePackVersion", "jurisdictionId", "layer", "position")
SELECT gen_random_uuid()::text, "id", "rulePackId", "rulePackVersion", NULL, 'STATE', 0
FROM "reviews"
WHERE "rulePackId" IS NOT NULL AND "rulePackVersion" IS NOT NULL;
