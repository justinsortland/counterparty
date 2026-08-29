import { createClient } from "@supabase/supabase-js";

// Worker-safe counterpart to createAdminClient() in ./admin.ts. Behaviorally
// identical (same service-role client construction, same env vars), but
// deliberately omits the "server-only" import guard used there: that marker
// package unconditionally throws when its module is actually evaluated
// outside bundler-managed resolution (Next.js's server/client boundary
// tooling) — verified directly, `import "server-only"` alone crashes a
// plain `tsx`-run script. The review-worker process (scripts/review-
// worker.ts) runs exactly that way, with no Next.js bundler in the loop, so
// importing ./admin.ts (or "server-only" itself) from worker-invoked code
// would crash the worker on load.
//
// Use this from worker-invoked code (lib/jobs/*, lib/documents/*). Continue
// using ./admin.ts's createAdminClient() from Next.js server actions/
// components.
export function createWorkerAdminClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}
