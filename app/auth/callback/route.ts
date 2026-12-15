import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { safeNext } from "@/lib/auth/redirects";

// Links from Supabase's default email templates, which only work in the browser
// that asked for them. Counterparty's own templates link to /auth/confirm.
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  // Only allowlisted paths, so the link can't send the user to another site
  const next = safeNext(searchParams.get("next"));
  const supabase = await createClient();

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(new URL(next, origin));
    }
  }

  // The sign-in page would send a signed-in visitor straight to the dashboard
  // and hide the error
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const failure = user ? "/auth/confirm?result=link_invalid" : "/login?error=confirmation_failed";
  return NextResponse.redirect(new URL(failure, origin));
}
