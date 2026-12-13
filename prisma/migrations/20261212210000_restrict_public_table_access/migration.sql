-- The app reads and writes these tables only through Prisma, as the table
-- owner. Supabase's data API roles get no access. See docs/SECURITY.md.

-- Fail instead of queueing behind a long transaction on a live database
SET LOCAL lock_timeout = '5s';

ALTER TABLE "artifact_extractions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "artifacts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "review_issues" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "review_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "review_rule_packs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reviews" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "submission_applicability_facts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "submission_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "submissions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "workspace_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "workspaces" ENABLE ROW LEVEL SECURITY;

-- Prisma's own table is absent when it replays migrations into a shadow database
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    ALTER TABLE public._prisma_migrations ENABLE ROW LEVEL SECURITY;
  END IF;
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated, PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated, PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated, PUBLIC;

-- Tables, sequences, and functions created later by this role. PUBLIC keeps
-- EXECUTE on new functions: that default is database-wide, not per schema.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated, PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated, PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
