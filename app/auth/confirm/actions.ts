"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { grantRecovery } from "@/lib/auth/recovery";
import { syncUserEmail } from "@/lib/users";
import { parseLink } from "./link";

// Runs only when the person presses the button, never on a plain visit, so a
// mail scanner or link preview that opens the link doesn't use up the token.
export async function confirmLink(formData: FormData): Promise<void> {
  const link = parseLink(formData.get("type"), formData.get("token_hash"));
  const supabase = await createClient();

  async function fail(): Promise<never> {
    // Sign-in pages send a signed-in visitor to the dashboard, which would hide
    // the error, so a signed-in visitor sees it here instead
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user) redirect("/auth/confirm?result=link_invalid");
    redirect(formData.get("type") === "recovery" ? "/forgot-password?error=link_invalid" : "/login?error=link_invalid");
  }

  if (!link) return fail();
  const { data, error } = await supabase.auth.verifyOtp({ type: link.type, token_hash: link.tokenHash });
  if (error) return fail();

  if (link.type === "email_change") {
    // The first of the two links is accepted without a session
    if (!data.session || !data.user?.email) redirect("/auth/confirm?result=email_change_half");
    await syncUserEmail(data.user.id, data.user.email);
    redirect("/settings?notice=email_changed");
  }

  if (!data.session) return fail();
  if (link.type === "recovery") {
    if (!(await grantRecovery(data.session.access_token))) return fail();
    redirect("/reset-password");
  }
  redirect("/dashboard");
}
