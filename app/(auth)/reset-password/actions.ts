"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { endRecovery, recoveryUser } from "@/lib/auth/recovery";
import { passwordUpdateError } from "@/lib/auth/messages";
import { newPasswordError } from "@/lib/auth/password-policy";

export type ResetState = { error: string | null; expired?: boolean };

export async function resetPassword(_state: ResetState, formData: FormData): Promise<ResetState> {
  const supabase = await createClient();
  if (!(await recoveryUser(supabase))) {
    return { error: "This reset link has expired. Request a new one.", expired: true };
  }

  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  const invalid = newPasswordError(password);
  if (invalid) return { error: invalid };
  if (password !== confirm) return { error: "The passwords don't match." };

  const { error } = await supabase.auth.updateUser({ password });
  if (error) return { error: passwordUpdateError(error) };

  // Ends every session, this one included. Access tokens already issued stay
  // valid until they expire, but Counterparty checks each request with
  // getUser(), which refuses a session that was signed out.
  await supabase.auth.signOut({ scope: "global" });
  await endRecovery();
  redirect("/login?notice=password_updated");
}
