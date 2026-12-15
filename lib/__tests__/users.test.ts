import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUserById } = vi.hoisted(() => ({ getUserById: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("../db", () => ({ db: {} }));
vi.mock("../supabase/admin", () => ({ createAdminClient: () => ({ auth: { admin: { getUserById } } }) }));

import { releaseEmail } from "../users";

let rows: Map<string, string>;
let deleting: Set<string>;
const tx = {
  $executeRaw: vi.fn(async () => 0),
  $queryRaw: vi.fn(async () => []),
  accountDeletion: {
    findUnique: async ({ where }: { where: { userId: string } }) => (deleting.has(where.userId) ? { id: `d-${where.userId}` } : null),
  },
  user: {
    findFirst: async ({ where }: { where: { email: string; NOT: { id: string } } }) => {
      const id = [...rows].find(([rowId, email]) => email === where.email && rowId !== where.NOT.id)?.[0];
      return id ? { id } : null;
    },
    update: async ({ where, data }: { where: { id: string }; data: { email: string } }) => {
      rows.set(where.id, data.email);
    },
  },
};
const authEmails = (emails: Record<string, string | null>) =>
  getUserById.mockImplementation(async (id: string) =>
    id in emails && emails[id] !== null
      ? { data: { user: { id, email: emails[id] } }, error: null }
      : { data: { user: null }, error: { status: 404, code: "user_not_found" } }
  );

beforeEach(() => {
  rows = new Map();
  deleting = new Set();
  getUserById.mockReset();
});

describe("releaseEmail", () => {
  it("does nothing when no other row holds the address", async () => {
    rows.set("alice", "alice@example.test");
    await releaseEmail(tx as never, "alice", "alice@example.test");
    expect(getUserById).not.toHaveBeenCalled();
  });

  it("refreshes an account that changed its email elsewhere", async () => {
    rows.set("alice", "old@example.test");
    authEmails({ alice: "new@example.test" });
    await releaseEmail(tx as never, "bob", "old@example.test");
    expect(rows.get("alice")).toBe("new@example.test");
  });

  it("follows a chain of stale addresses", async () => {
    rows.set("alice", "a@example.test").set("carol", "b@example.test");
    authEmails({ alice: "b@example.test", carol: "c@example.test" });
    await releaseEmail(tx as never, "bob", "a@example.test");
    expect(rows.get("alice")).toBe("b@example.test");
    expect(rows.get("carol")).toBe("c@example.test");
  });

  it("gives an account deleted from Supabase Auth an address nobody can have", async () => {
    rows.set("gone", "old@example.test");
    authEmails({ gone: null });
    await releaseEmail(tx as never, "bob", "old@example.test");
    expect(rows.get("gone")).toBe("gone@deleted.invalid");
  });

  it("refuses when Supabase Auth says the other account still has the address", async () => {
    rows.set("alice", "same@example.test");
    authEmails({ alice: "same@example.test" });
    await expect(releaseEmail(tx as never, "bob", "same@example.test")).rejects.toThrow();
    expect(rows.get("alice")).toBe("same@example.test");
  });

  it("refuses when Supabase Auth can't be reached", async () => {
    rows.set("alice", "old@example.test");
    getUserById.mockResolvedValue({ data: { user: null }, error: { status: 0, message: "fetch failed" } });
    await expect(releaseEmail(tx as never, "bob", "old@example.test")).rejects.toThrow();
  });

  it("never gives an account pending deletion its address back from Supabase Auth", async () => {
    rows.set("alice", "old@example.test");
    deleting.add("alice");
    authEmails({ alice: "new@example.test" });
    await releaseEmail(tx as never, "bob", "old@example.test");
    expect(rows.get("alice")).toBe("alice@deleted.invalid");
    expect(getUserById).not.toHaveBeenCalled();
  });
});
