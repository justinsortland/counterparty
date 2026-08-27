-- AlterTable
ALTER TABLE "review_issues" ADD COLUMN     "evidence" JSONB NOT NULL DEFAULT '[]';
