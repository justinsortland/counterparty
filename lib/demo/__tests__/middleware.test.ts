import { beforeEach, describe, expect, it, vi } from "vitest";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";

const { getUser } = vi.hoisted(() => ({ getUser: vi.fn() }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser } }) }));

const { config, middleware } = await import("@/middleware");
const runsOn = (url: string) => unstable_doesMiddlewareMatch({ config, url });

describe("middleware matcher", () => {
  it.each([
    "/demo",
    "/demo/",
    "/demo?x=1",
    "/demo/submissions",
    "/demo/submissions/maple-street-adu/compare?from=1&to=2",
    "/demo/anything/else",
  ])("skips %s", (url) => expect(runsOn(url)).toBe(false));

  it.each([
    "/",
    "/login",
    "/signup",
    "/dashboard",
    "/dashboard/demo",
    "/submissions",
    "/submissions/demo",
    "/submissions/abc/report",
    "/submissions/templates",
    "/auth/callback",
    "/demonstration",
    "/demo-x",
    "/demos/submissions",
  ])("still runs on %s", (url) => expect(runsOn(url)).toBe(true));
});

describe("middleware redirects", () => {
  beforeEach(() => getUser.mockReset());
  const visit = async (path: string, user: object | null) => {
    getUser.mockResolvedValue({ data: { user } });
    return (await middleware(new NextRequest(`http://localhost${path}`))).headers.get("location");
  };

  it("still guards private and auth pages", async () => {
    expect(await visit("/dashboard", null)).toBe("http://localhost/login");
    expect(await visit("/dashboard", { id: "u" })).toBeNull();
    expect(await visit("/login", { id: "u" })).toBe("http://localhost/dashboard");
  });
});
