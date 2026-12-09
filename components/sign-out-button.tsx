import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export function SignOutButton() {
  async function handleSignOut() {
    "use server";

    const supabase = await createClient();
    const { error } = await supabase.auth.signOut();

    if (error) {
      throw new Error("Failed to sign out");
    }

    redirect("/login");
  }

  return (
    <form action={handleSignOut}>
      <button
        type="submit"
        className="w-full rounded-md px-3 py-1.5 text-left text-sm text-zinc-500 transition-colors hover:bg-zinc-50 hover:text-zinc-700"
      >
        Sign out
      </button>
    </form>
  );
}