import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { bootstrapWorkspace } from "@/lib/bootstrap";
import { AppShell } from "@/components/app-shell";
import { SignOutButton } from "@/components/sign-out-button";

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

  return (
    <AppShell
      sidebarFooter={
        <>
          <p className="hidden truncate px-1 text-xs text-zinc-600 sm:block md:mb-2">{user.email}</p>
          <SignOutButton />
        </>
      }
    >
      {children}
    </AppShell>
  );
}
