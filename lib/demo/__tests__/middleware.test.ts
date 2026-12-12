import { beforeEach, describe, expect, it, vi } from "vitest";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";

const { getUser, createServerClient } = vi.hoisted(() => ({ getUser: vi.fn(), createServerClient: vi.fn() }));
vi.mock("@supabase/ssr", () => ({ createServerClient }));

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
  type Cookies = { setAll: (cookies: { name: string; value: string; options: object }[]) => void };
  const SESSION = "sb-project-auth-token=x";

  beforeEach(() => {
    getUser.mockReset();
    createServerClient.mockReset().mockReturnValue({ auth: { getUser } });
  });
  const visit = (path: string, user: object | null, cookie = "") => {
    getUser.mockResolvedValue({ data: { user } });
    return middleware(new NextRequest(`http://localhost${path}`, { headers: { cookie } }));
  };
  const location = async (...args: Parameters<typeof visit>) => (await visit(...args)).headers.get("location");

  it("still guards private and auth pages", async () => {
    expect(await location("/dashboard", null)).toBe("http://localhost/login");
    expect(await location("/dashboard", { id: "u" })).toBeNull();
    expect(await location("/login", { id: "u" })).toBe("http://localhost/dashboard");
  });

  it("serves the landing page to guests without contacting Supabase", async () => {
    expect(await location("/", null)).toBeNull();
    expect(await location("/", null, "theme=dark; sb-project-auth-token-code-verifier=x")).toBeNull();
    expect(createServerClient).not.toHaveBeenCalled();
  });

  it("sends signed-in visitors from the landing page to the dashboard", async () => {
    expect(await location("/", { id: "u" }, SESSION)).toBe("http://localhost/dashboard");
    expect(await location("/", { id: "u" }, "sb-project-auth-token.0=x")).toBe("http://localhost/dashboard");
  });

  it("shows the landing page when the session is no longer valid", async () => {
    expect(await location("/", null, SESSION)).toBeNull();
    expect(createServerClient).toHaveBeenCalledOnce();
  });

  it("keeps refreshed session cookies on redirects", async () => {
    createServerClient.mockImplementation((_url, _key, { cookies }: { cookies: Cookies }) => ({
      auth: {
        getUser: async () => {
          cookies.setAll([{ name: "sb-project-auth-token", value: "new", options: { path: "/" } }]);
          return { data: { user: { id: "u" } } };
        },
      },
    }));
    const response = await visit("/", null, SESSION);
    expect(response.headers.get("location")).toBe("http://localhost/dashboard");
    expect(response.cookies.get("sb-project-auth-token")?.value).toBe("new");
  });
});
