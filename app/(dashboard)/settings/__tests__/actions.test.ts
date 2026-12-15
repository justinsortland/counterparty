import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  getUser: vi.fn(),
  updateUser: vi.fn(),
  signOut: vi.fn(),
  adminSignOut: vi.fn(),
  recent: vi.fn(),
  membership: vi.fn(),
  workspaceUpdate: vi.fn(),
  userUpdate: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: m.getUser,
      updateUser: m.updateUser,
      signOut: m.signOut,
      getSession: async () => ({ data: { session: { access_token: "token" } } }),
      admin: { signOut: m.adminSignOut },
    },
  }),
}));
vi.mock("@/lib/auth/recent-auth", () => ({ recentlyAuthenticatedUser: m.recent }));
vi.mock("@/lib/workspace", () => ({ getMembership: m.membership }));
vi.mock("@/lib/db", () => ({ db: { workspace: { update: m.workspaceUpdate }, user: { update: m.userUpdate } } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));

import { changeEmail, changePassword, renameWorkspace, updateDisplayName } from "../actions";

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
const user = { id: "alice", email: "alice@example.test" };
const PASSWORD = "a-long-enough-new-password";

beforeEach(() => {
  vi.clearAllMocks();
  m.getUser.mockResolvedValue({ data: { user } });
  m.updateUser.mockResolvedValue({ error: null });
  m.signOut.mockResolvedValue({ error: null });
  m.adminSignOut.mockResolvedValue({ error: null });
});

describe("changePassword", () => {
  it("refuses without a recent password sign-in", async () => {
    m.recent.mockResolvedValue(null);
    expect(await changePassword({}, form({ password: PASSWORD, confirm: PASSWORD }))).toEqual({
      error: "Enter your current password again.",
    });
    expect(m.updateUser).not.toHaveBeenCalled();
  });

  it("checks the new password on the server too", async () => {
    m.recent.mockResolvedValue(user);
    expect((await changePassword({}, form({ password: "short", confirm: "short" }))).error).toMatch(/15/);
    expect((await changePassword({}, form({ password: PASSWORD, confirm: `${PASSWORD}x` }))).error).toMatch(/match/);
    expect(m.updateUser).not.toHaveBeenCalled();
  });

  it("changes it and signs out the other sessions", async () => {
    m.recent.mockResolvedValue(user);
    expect((await changePassword({}, form({ password: PASSWORD, confirm: PASSWORD }))).message).toBe(
      "Password changed. You were signed out on your other devices."
    );
    expect(m.updateUser).toHaveBeenCalledWith({ password: PASSWORD });
    expect(m.adminSignOut).toHaveBeenCalledWith("token", "others");
  });

  it("keeps the change but promises nothing when the sign-out isn't confirmed", async () => {
    m.recent.mockResolvedValue(user);
    const error = { status: 503, message: "raw Supabase detail" };
    m.signOut.mockResolvedValue({ error });
    m.adminSignOut.mockResolvedValue({ error });
    const state = await changePassword({}, form({ password: PASSWORD, confirm: PASSWORD }));
    expect(state.error).toBeUndefined();
    expect(state.message).toMatch(/^Password changed\. We couldn't confirm/);
    expect(state.message).not.toContain("raw Supabase detail");
  });
});

describe("changeEmail", () => {
  it("refuses without a recent password sign-in", async () => {
    m.recent.mockResolvedValue(null);
    expect((await changeEmail({}, form({ email: "new@example.test" }))).error).toMatch(/current password/);
    expect(m.updateUser).not.toHaveBeenCalled();
  });

  it("refuses the current or an invalid address", async () => {
    m.recent.mockResolvedValue(user);
    expect((await changeEmail({}, form({ email: " ALICE@example.test " }))).error).toMatch(/already/);
    expect((await changeEmail({}, form({ email: "nope" }))).error).toMatch(/valid email/);
    expect(m.updateUser).not.toHaveBeenCalled();
  });

  it("asks Supabase to confirm both addresses", async () => {
    m.recent.mockResolvedValue(user);
    const { message } = await changeEmail({}, form({ email: "New@Example.test" }));
    expect(m.updateUser).toHaveBeenCalledWith({ email: "new@example.test" });
    expect(message).toContain("alice@example.test");
    expect(message).toContain("new@example.test");
  });
});

it("answers the same for an address another account uses", async () => {
  m.recent.mockResolvedValue(user);
  m.updateUser.mockResolvedValue({ error: { code: "email_exists", status: 422 } });
  const taken = await changeEmail({}, form({ email: "taken@example.test" }));
  m.updateUser.mockResolvedValue({ error: null });
  const free = await changeEmail({}, form({ email: "taken@example.test" }));
  expect(taken).toEqual(free);
});

describe("renameWorkspace", () => {
  it("renames only the signed-in owner's own workspace, whatever the form says", async () => {
    m.membership.mockResolvedValue({ workspaceId: "w-alice", role: "OWNER" });
    await renameWorkspace({}, form({ name: " New name ", workspaceId: "w-bob" }));
    expect(m.membership).toHaveBeenCalledWith("alice");
    expect(m.workspaceUpdate).toHaveBeenCalledWith({ where: { id: "w-alice" }, data: { name: "New name" } });
  });

  it("refuses a member who isn't the owner", async () => {
    m.membership.mockResolvedValue({ workspaceId: "w-alice", role: "MEMBER" });
    expect((await renameWorkspace({}, form({ name: "Mine now" }))).error).toMatch(/owner/);
    expect(m.workspaceUpdate).not.toHaveBeenCalled();
  });

  it("sends a signed-out visitor to sign in", async () => {
    m.getUser.mockResolvedValue({ data: { user: null } });
    await expect(renameWorkspace({}, form({ name: "x" }))).rejects.toThrow("REDIRECT:/login");
  });
});

describe("updateDisplayName", () => {
  it("saves the signed-in user's own name", async () => {
    await updateDisplayName({}, form({ name: "  Ada  " }));
    expect(m.userUpdate).toHaveBeenCalledWith({ where: { id: "alice" }, data: { name: "Ada" } });
  });
});
