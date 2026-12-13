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
        className="tap-target w-full whitespace-nowrap rounded-md px-3 py-1.5 text-left text-sm text-zinc-600 transition-colors hover:bg-zinc-200/40 hover:text-zinc-900"
      >
        Sign out
      </button>
    </form>
  );
}