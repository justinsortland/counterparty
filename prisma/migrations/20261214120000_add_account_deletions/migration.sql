-- Additive. Nothing existing reads or writes this table. See "Account deletion"
-- in docs/SECURITY.md.

SET LOCAL lock_timeout = '5s';

CREATE TABLE "account_deletions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceIds" TEXT[],
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "authDeletedAt" TIMESTAMP(3),
    "dataDeletedAt" TIMESTAMP(3),
    "filesClearedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "claimToken" TEXT,
    "claimExpiresAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "lastErrorAt" TIMESTAMP(3),

    CONSTRAINT "account_deletions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "account_deletions_userId_key" ON "account_deletions"("userId");
CREATE INDEX "account_deletions_completedAt_nextAttemptAt_idx" ON "account_deletions"("completedAt", "nextAttemptAt");

-- Same protection as every other table: RLS on, no policies, nothing granted to
-- the data API roles. The default privileges already withhold new tables; this
-- states it for this table too.
ALTER TABLE "account_deletions" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "account_deletions" FROM anon, authenticated, PUBLIC;
