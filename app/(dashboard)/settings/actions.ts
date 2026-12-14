"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { db } from "@/lib/db";
import { getMembership, refuseIfDeleting } from "@/lib/workspace";
import { cleanName } from "@/lib/profile";
import { recentlyAuthenticatedUser } from "@/lib/auth/recent-auth";
import { endSessions } from "@/lib/auth/sessions";
import { INVALID_EMAIL, looksLikeEmail, passwordUpdateError } from "@/lib/auth/messages";
import { newPasswordError } from "@/lib/auth/password-policy";
import { DELETED_PATH, accountDeletionAllowed, whileActive } from "@/lib/account-deletion/state";
import { checkProject } from "@/lib/account-deletion/project";
import { deletionAdminClient, recordDeletion, runDeletion } from "@/lib/account-deletion/run";

export type SettingsState = { error?: string; message?: string };

const REAUTH = "Enter your current password again.";

async function signedInUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  await refuseIfDeleting(user.id);
  return user;
}

async function recentUser(supabase: Awaited<ReturnType<typeof createClient>>) {
  const user = await recentlyAuthenticatedUser(supabase);
  if (user) await refuseIfDeleting(user.id);
  return user;
}

export async function updateDisplayName(_state: SettingsState, formData: FormData): Promise<SettingsState> {
  const user = await signedInUser();
  const result = cleanName(formData.get("name"), { label: "Name", required: false });
  if ("error" in result) return { error: result.error };

  // Takes turns with a deletion request, so a scrubbed name can't come back
  const saved = await whileActive(user.id, (tx) => tx.user.update({ where: { id: user.id }, data: { name: result.value } }));
  if (!saved) await refuseIfDeleting(user.id);
  revalidatePath("/", "layout");
  return { message: result.value ? "Name saved." : "Name removed." };
}

export async function renameWorkspace(_state: SettingsState, formData: FormData): Promise<SettingsState> {
  const user = await signedInUser();
  const result = cleanName(formData.get("name"), { label: "Workspace name", required: true });
  if ("error" in result) return { error: result.error };

  // The workspace comes from the session, never from the form
  const { workspaceId, role } = await getMembership(user.id);
  if (role !== "OWNER") return { error: "Only the workspace owner can rename it." };

  await db.workspace.update({ where: { id: workspaceId }, data: { name: result.value! } });
  revalidatePath("/settings");
  return { message: "Workspace renamed." };
}

export async function changePassword(_state: SettingsState, formData: FormData): Promise<SettingsState> {
  const supabase = await createClient();
  if (!(await recentUser(supabase))) return { error: REAUTH };

  const password = String(formData.get("password") ?? "");
  const invalid = newPasswordError(password);
  if (invalid) return { error: invalid };
  if (password !== formData.get("confirm")) return { error: "The new passwords don't match." };

  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    return { error: error.code === "reauthentication_needed" ? REAUTH : passwordUpdateError(error) };
  }
  // Other devices sign in again. Their access tokens stay valid until they
  // expire, but every page checks the session with getUser().
  if (!(await endSessions(supabase, "others"))) {
    return {
      message:
        "Password changed. We couldn't confirm that your other devices were signed out. To end every session, use Sign out, then sign in again.",
    };
  }
  return { message: "Password changed. You were signed out on your other devices." };
}

export async function changeEmail(_state: SettingsState, formData: FormData): Promise<SettingsState> {
  const supabase = await createClient();
  const user = await recentUser(supabase);
  if (!user) return { error: REAUTH };

  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  if (!looksLikeEmail(email)) return { error: INVALID_EMAIL };
  if (email === user.email?.toLowerCase()) return { error: "That's already your email address." };

  // Supabase sends a link to both addresses, and changes the email only after
  // both are opened. users.email follows once the change is confirmed.
  const { error } = await supabase.auth.updateUser({ email });
  const sent = {
    message: `We sent a link to ${user.email} and to ${email}. Your email changes after both links are opened.`,
  };
  // An address another account uses gets the same answer, so this page can't
  // be used to find accounts. Supabase sends nothing in that case.
  if (error && error.code !== "email_exists") {
    switch (error.code) {
      case "email_address_invalid":
      case "validation_failed":
        return { error: INVALID_EMAIL };
      case "over_email_send_rate_limit":
      case "over_request_rate_limit":
        return { error: "Wait a minute before asking for another change." };
      default:
        return { error: "We couldn't start the change. Try again in a few minutes." };
    }
  }
  revalidatePath("/settings");
  return sent;
}

const AUTH_COOKIE = /^sb-.+-auth-token(\.\d+)?$/;

export async function deleteAccount(_state: SettingsState, formData: FormData): Promise<SettingsState> {
  if (!accountDeletionAllowed()) return { error: "Account deletion isn't available." };

  const supabase = await createClient();
  const user = await recentUser(supabase);
  if (!user?.email) return { error: REAUTH };

  const typed = String(formData.get("confirmEmail") ?? "").trim().toLowerCase();
  if (typed !== user.email.toLowerCase()) return { error: "Type your email address exactly as shown to confirm." };

  // Nothing is changed unless Supabase Auth and Storage are reachable and
  // belong to the same project as the database.
  const health = await checkProject(deletionAdminClient(), user.id);
  if (health.auth === "mismatch" || health.storage === "mismatch") {
    console.error("[account-deletion] request refused: CONFIG_MISMATCH");
    return { error: "Account deletion isn't available right now. Nothing was changed." };
  }
  if (health.auth !== "ok" || health.storage !== "ok") {
    return { error: "We couldn't reach our account service. Nothing was changed. Try again in a few minutes." };
  }

  // Also refused while requests are paused in the database (docs/SECURITY.md)
  const outcome = await recordDeletion(user.id).catch((error: unknown) => {
    const paused = error instanceof Error && error.message.includes("account deletion requests are paused");
    console.error(`[account-deletion] request ${paused ? "refused: requests are paused" : `failed: ${error instanceof Error ? error.name : "unknown"}`}`);
    return null;
  });
  if (!outcome) return { error: "Account deletion isn't available right now. Try again later." };
  if ("error" in outcome) {
    return { error: "You own a workspace that other people belong to, so your account can't be deleted yet." };
  }

  // Short enough to finish inside the request's time limit. The worker does the rest.
  await runDeletion(outcome.id, { budgetMs: 20_000 }).catch(() => {
    console.error(`[account-deletion] ${outcome.id} first attempt failed; the worker will retry`);
  });

  await supabase.auth.signOut({ scope: "global" }).catch(() => {});
  const jar = await cookies();
  for (const { name } of jar.getAll()) if (AUTH_COOKIE.test(name)) jar.delete(name);
  redirect(`${DELETED_PATH}?id=${outcome.id}`);
}
