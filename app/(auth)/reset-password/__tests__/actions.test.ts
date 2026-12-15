import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  updateUser: vi.fn(),
  signOut: vi.fn(),
  adminSignOut: vi.fn(),
  recoveryUser: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...m.jar].map(([name, value]) => ({ name, value })),
    delete: (cookie: string | { name: string }) => m.jar.delete(typeof cookie === "string" ? cookie : cookie.name),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      updateUser: m.updateUser,
      signOut: m.signOut,
      getSession: async () => ({ data: { session: { access_token: "token" } } }),
      admin: { signOut: m.adminSignOut },
    },
  }),
}));
vi.mock("@/lib/auth/recovery", async (original) => ({
  ...(await original<typeof import("@/lib/auth/recovery")>()),
  recoveryUser: m.recoveryUser,
}));

import { NOTICE_MESSAGES } from "@/lib/auth/messages";
import { resetPassword } from "../actions";

const PASSWORD = "a-long-enough-new-password";
const submit = (password = PASSWORD) => {
  const data = new FormData();
  data.set("password", password);
  data.set("confirm", password);
  return resetPassword({ error: null }, data);
};
const COOKIES = ["sb-project-auth-token", "sb-project-auth-token.0", "sb-project-auth-token.1", "sb-project-auth-token-code-verifier", "cp_recovery", "theme"];

beforeEach(() => {
  vi.clearAllMocks();
  m.jar.clear();
  for (const name of COOKIES) m.jar.set(name, "value");
  m.recoveryUser.mockResolvedValue({ id: "alice" });
  m.updateUser.mockResolvedValue({ error: null });
  m.signOut.mockResolvedValue({ error: null });
  m.adminSignOut.mockResolvedValue({ error: null });
});

describe("resetPassword", () => {
  it("ends every session and says so once Supabase confirms it", async () => {
    await expect(submit()).rejects.toThrow(/^REDIRECT:\/login\?notice=password_updated$/);
    expect(m.adminSignOut).toHaveBeenCalledWith("token", "global");
    expect([...m.jar.keys()]).toEqual(["theme"]);
  });

  it.each([
    ["returns an error", () => Promise.resolve({ error: { status: 503, message: "raw Supabase detail" } })],
    ["throws", () => Promise.reject(new Error("raw Supabase detail"))],
  ])("signs this browser out and promises nothing when the sign-out %s", async (_, answer) => {
    m.signOut.mockImplementation(answer);
    m.adminSignOut.mockImplementation(answer);
    await expect(submit()).rejects.toThrow(/^REDIRECT:\/login\?notice=password_updated_unconfirmed$/);
    expect([...m.jar.keys()]).toEqual(["theme"]);
  });

  it("keeps the session and the authorization when the password wasn't changed", async () => {
    m.updateUser.mockResolvedValue({ error: { status: 500, message: "raw Supabase detail" } });
    const { error } = await submit();
    expect(error).not.toContain("raw Supabase detail");
    expect(m.adminSignOut).not.toHaveBeenCalled();
    expect([...m.jar.keys()]).toEqual(COOKIES);
  });

  it("has a notice for both outcomes, and only one claims a sign-out", () => {
    expect(NOTICE_MESSAGES.password_updated).toMatch(/signed out everywhere/);
    expect(NOTICE_MESSAGES.password_updated_unconfirmed).toMatch(/password was changed, but we couldn't confirm/);
  });
});
