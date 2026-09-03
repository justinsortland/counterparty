-- CreateEnum
CREATE TYPE "ResolutionStatus" AS ENUM ('UNRESOLVED', 'RESOLVED', 'USER_CONFIRMED', 'AMBIGUOUS');

-- AlterTable
ALTER TABLE "submissions" ADD COLUMN     "resolutionSource" TEXT,
ADD COLUMN     "resolutionStatus" "ResolutionStatus" NOT NULL DEFAULT 'UNRESOLVED',
ADD COLUMN     "resolvedJurisdictionId" TEXT;
