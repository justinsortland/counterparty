import { cookies } from "next/headers";
import type { SupabaseClient } from "@supabase/supabase-js";

// Supabase stores the session in "sb-<project>-auth-token", split into ".0",
// ".1" and so on when it is large. The browser that asked for a reset link also
// has a one-time "-code-verifier".
const AUTH_COOKIE = /^sb-.+-auth-token(\.\d+|-code-verifier)?$/;
const TIMEOUT_MS = 10_000;

// Ends sessions after a password change, and says whether Supabase confirmed
// it. auth.signOut() can't be used for that: it reports 401, 403 and 404 as
// success. This is the request it makes, with those errors kept.
export async function endSessions(supabase: SupabaseClient, scope: "global" | "others"): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), TIMEOUT_MS);
  });
  const request = async () => {
    const { data } = await supabase.auth.getSession();
    if (!data.session) return false;
    const { error } = await supabase.auth.admin.signOut(data.session.access_token, scope);
    return !error;
  };
  try {
    return await Promise.race([request().catch(() => false), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Signs this browser out without needing Supabase
export async function clearSessionCookies(): Promise<void> {
  const jar = await cookies();
  for (const { name } of jar.getAll()) if (AUTH_COOKIE.test(name)) jar.delete(name);
}
