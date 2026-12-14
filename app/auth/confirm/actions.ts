"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { grantRecovery } from "@/lib/auth/recovery";
import { parseLink } from "./link";

// Runs only when the person presses the button, never on a plain visit, so a
// mail scanner or link preview that opens the link doesn't use up the token.
export async function confirmLink(formData: FormData): Promise<void> {
  const link = parseLink(formData.get("type"), formData.get("token_hash"));
  const failure = formData.get("type") === "recovery" ? "/forgot-password?error=link_invalid" : "/login?error=link_invalid";
  if (!link) redirect(failure);

  const supabase = await createClient();
  const { data, error } = await supabase.auth.verifyOtp({ type: link.type, token_hash: link.tokenHash });
  if (error || !data.session) redirect(failure);

  if (link.type === "recovery") {
    if (!(await grantRecovery(data.session.access_token))) redirect(failure);
    redirect("/reset-password");
  }
  redirect("/dashboard");
}
