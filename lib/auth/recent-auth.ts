import type { SupabaseClient } from "@supabase/supabase-js";

// Changing the email or password needs the current password, entered on the
// page moments before. The browser signs in again with it, so the password
// never reaches Counterparty's server, and the new session records the time.
export const REAUTH_WINDOW_SECONDS = 5 * 60;

type Claims = { amr?: unknown };

export function hasRecentPassword(claims: Claims | null | undefined, nowSeconds: number): boolean {
  if (!claims || !Array.isArray(claims.amr)) return false;
  return claims.amr.some(
    (entry) =>
      entry?.method === "password" &&
      typeof entry.timestamp === "number" &&
      entry.timestamp <= nowSeconds + 60 &&
      nowSeconds - entry.timestamp <= REAUTH_WINDOW_SECONDS
  );
}

// getUser() first, so a signed-out session is refused before its claims are read
export async function recentlyAuthenticatedUser(supabase: SupabaseClient) {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase.auth.getClaims();
  return hasRecentPassword(data?.claims, Math.floor(Date.now() / 1000)) ? user : null;
}
