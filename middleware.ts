import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// Supabase stores the session in "sb-<project>-auth-token", split into ".0",
// ".1" and so on when it is large.
const AUTH_COOKIE = /^sb-.+-auth-token(\.\d+)?$/;

export async function middleware(request: NextRequest) {
  // Without a session cookie there is no one to redirect, so the public landing
  // page loads without waiting on Supabase.
  if (request.nextUrl.pathname === "/" && !request.cookies.getAll().some((c) => AUTH_COOKIE.test(c.name))) {
    return NextResponse.next({ request });
  }

  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Refresh session — must call getUser() to keep session alive.
  // Do not use getSession() here; it's not safe on the server.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;

  // getUser() may have refreshed the session, so a redirect has to carry the
  // new cookies too.
  function redirectTo(path: string) {
    const url = request.nextUrl.clone();
    url.pathname = path;
    const response = NextResponse.redirect(url);
    supabaseResponse.cookies.getAll().forEach((cookie) => response.cookies.set(cookie));
    return response;
  }

  // Unauthenticated users cannot access protected routes
  if (!user && pathname.startsWith("/dashboard")) {
    return redirectTo("/login");
  }

  // Authenticated users are sent away from the landing and auth pages
  if (user && (pathname === "/" || pathname === "/login" || pathname === "/signup")) {
    return redirectTo("/dashboard");
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    // Run on all paths except Next.js internals, static files, and the public
    // demo. `demo(?:/|$)` excludes only /demo and its descendants, so a path
    // like /demonstration still runs this middleware.
    "/((?!_next/static|_next/image|favicon.ico|demo(?:/|$)|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
