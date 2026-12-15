import { cookies } from "next/headers";
import type { SupabaseClient } from "@supabase/supabase-js";
import { pendingDeletion } from "@/lib/account-deletion/state";

// Supabase gives a session from a reset link the same "otp" sign-in method as
// one from a confirmation link, so this cookie records which session came from
// a reset link. It holds that session's id and only reaches /reset-password.
export const RECOVERY_COOKIE = "cp_recovery";
const RECOVERY_PATH = "/reset-password";
export const RECOVERY_WINDOW_SECONDS = 15 * 60;

type Claims = { session_id?: unknown; amr?: unknown };

export function isRecoveryAuthorized(grant: string | undefined, claims: Claims | null | undefined, nowSeconds: number): boolean {
  if (!grant || !claims || typeof claims.session_id !== "string" || claims.session_id !== grant) return false;
  if (!Array.isArray(claims.amr)) return false;
  return claims.amr.some(
    (entry) =>
      entry?.method === "otp" &&
      typeof entry.timestamp === "number" &&
      entry.timestamp <= nowSeconds + 60 &&
      nowSeconds - entry.timestamp <= RECOVERY_WINDOW_SECONDS
  );
}

// Reads the session id from a token Supabase has just issued to this server
function sessionIdOf(accessToken: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString());
    return typeof payload.session_id === "string" ? payload.session_id : null;
  } catch {
    return null;
  }
}

export async function grantRecovery(accessToken: string): Promise<boolean> {
  const sessionId = sessionIdOf(accessToken);
  if (!sessionId) return false;
  (await cookies()).set(RECOVERY_COOKIE, sessionId, {
    path: RECOVERY_PATH,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: RECOVERY_WINDOW_SECONDS,
  });
  return true;
}

export async function endRecovery(): Promise<void> {
  (await cookies()).delete({ name: RECOVERY_COOKIE, path: RECOVERY_PATH });
}

// getUser() asks Supabase, so a session that was signed out is refused even
// while its access token has not expired. Only then are its claims trusted.
export async function recoveryUser(supabase: SupabaseClient) {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  if (await pendingDeletion(user.id)) return null;
  const { data } = await supabase.auth.getClaims();
  const grant = (await cookies()).get(RECOVERY_COOKIE)?.value;
  return isRecoveryAuthorized(grant, data?.claims, Math.floor(Date.now() / 1000)) ? user : null;
}
