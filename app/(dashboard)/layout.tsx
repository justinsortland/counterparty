import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { bootstrapWorkspace } from "@/lib/bootstrap";
import { db } from "@/lib/db";
import { syncUserEmail } from "@/lib/users";
import { AppShell } from "@/components/app-shell";
import { SignOutButton } from "@/components/sign-out-button";

// Every upload and other action in the app finishes or is stopped by then. The
// last file sweep of an account deletion waits well past it.
export const maxDuration = 60;

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  await bootstrapWorkspace(user.id, user.email!, user.user_metadata?.name);
  const profile = await db.user.findUnique({ where: { id: user.id }, select: { name: true, email: true } });

  // Supabase Auth owns the address. Catch up after a change confirmed elsewhere.
  if (profile && user.email && profile.email !== user.email) {
    await syncUserEmail(user.id, user.email).catch(() => {
      console.error("[layout] could not update the stored email");
    });
  }

  return (
    <AppShell
      sidebarFooter={
        <>
          <div className="hidden min-w-0 px-1 sm:block md:mb-2">
            {profile?.name && <p className="truncate text-sm font-medium text-zinc-900">{profile.name}</p>}
            <p className="truncate text-xs text-zinc-600">{user.email}</p>
          </div>
          <SignOutButton />
        </>
      }
    >
      {children}
    </AppShell>
  );
}
