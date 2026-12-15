import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A small in-memory stand-in for the three tables involved. Each call takes a
// turn of the event loop, writes stay invisible to other requests until commit,
// and the advisory lock is held until the transaction ends, as in Postgres.

type Member = { id: string; userId: string; workspaceId: string; createdAt: number };

const { store, db, mockGetUser } = vi.hoisted(() => {
  const store = {
    users: new Map<string, { id: string; email: string }>(),
    workspaces: [] as string[],
    members: [] as Member[],
    locks: new Map<string, Promise<void>>(),
    deleting: new Set<string>(),
    transactions: 0,
    nextId: 1,
  };
  const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const oldest = (rows: Member[], userId: string) =>
    rows.filter((m) => m.userId === userId).sort((a, b) => a.createdAt - b.createdAt)[0] ?? null;

  const accountDeletion = {
    findUnique: async ({ where }: { where: { userId: string } }) => {
      await turn();
      return store.deleting.has(where.userId) ? { id: `deletion-${where.userId}` } : null;
    },
  };
  const db = {
    accountDeletion,
    workspaceMember: {
      findFirst: async ({ where }: { where: { userId: string } }) => {
        await turn();
        return oldest(store.members, where.userId);
      },
      findFirstOrThrow: async ({ where }: { where: { userId: string } }) => {
        await turn();
        const member = oldest(store.members, where.userId);
        if (!member) throw Object.assign(new Error("No record was found"), { code: "P2025" });
        return member;
      },
    },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        await turn();
        return store.users.get(where.id) ?? null;
      },
    },
    submission: { count: async () => 0, findMany: async () => [] },
    review: { findMany: async () => [] },
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      store.transactions++;
      const pending: (() => void)[] = [];
      const releases: (() => void)[] = [];
      const tx = {
        $executeRaw: async (_sql: TemplateStringsArray, key: string) => {
          while (store.locks.has(key)) await store.locks.get(key);
          let release!: () => void;
          store.locks.set(key, new Promise((resolve) => (release = resolve)));
          releases.push(() => {
            store.locks.delete(key);
            release();
          });
        },
        accountDeletion,
        workspaceMember: {
          findFirst: db.workspaceMember.findFirst,
          create: async ({ data }: { data: { userId: string; workspaceId: string } }) => {
            await turn();
            const id = store.nextId++;
            pending.push(() => store.members.push({ ...data, id: `m${id}`, createdAt: id }));
          },
        },
        user: {
          findFirst: async () => null,
          upsert: async ({ create }: { create: { id: string; email: string } }) => {
            await turn();
            pending.push(() => store.users.set(create.id, create));
          },
        },
        workspace: {
          create: async () => {
            await turn();
            const id = `w${store.nextId++}`;
            pending.push(() => store.workspaces.push(id));
            return { id };
          },
        },
      };
      try {
        const result = await run(tx);
        pending.forEach((write) => write());
        return result;
      } finally {
        releases.forEach((release) => release());
      }
    },
  };
  return { store, db, mockGetUser: vi.fn() };
});

vi.mock("@/lib/db", () => ({ db }));
vi.mock("../db", () => ({ db }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: mockGetUser } }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("../supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/submissions/get-open-critical-issue-count", () => ({ getOpenCriticalIssueCount: async () => 0 }));
vi.mock("@/components/app-shell", () => ({ AppShell: () => null }));
vi.mock("@/components/sign-out-button", () => ({ SignOutButton: () => null }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));

import DashboardLayout from "@/app/(dashboard)/layout";
import DashboardPage from "@/app/(dashboard)/dashboard/page";
import { bootstrapWorkspace } from "../bootstrap";
import { getWorkspaceId } from "../workspace";

const signIn = (id: string | null) =>
  mockGetUser.mockResolvedValue({ data: { user: id && { id, email: `${id}@example.test`, user_metadata: {} } } });

// Next.js starts the page without waiting for the layout
const loadDashboard = () => Promise.all([DashboardPage(), DashboardLayout({ children: null })]);

beforeEach(() => {
  store.users.clear();
  store.workspaces.length = 0;
  store.members.length = 0;
  store.transactions = 0;
  store.deleting.clear();
});

describe("first dashboard load", () => {
  it("works for a fresh account and creates one workspace", async () => {
    signIn("alice");
    await expect(loadDashboard()).resolves.toBeDefined();
    expect(store.workspaces).toHaveLength(1);
    expect(store.members).toHaveLength(1);
    expect(store.users.get("alice")?.email).toBe("alice@example.test");
  });

  it("creates one workspace when several first requests arrive together", async () => {
    signIn("alice");
    await Promise.all([loadDashboard(), loadDashboard(), loadDashboard()]);
    expect(store.workspaces).toHaveLength(1);
    expect(store.members).toHaveLength(1);
  });

  it("gives every concurrent request the same workspace", async () => {
    const ids = await Promise.all(Array.from({ length: 5 }, () => bootstrapWorkspace("alice", "alice@example.test")));
    expect(new Set(ids)).toEqual(new Set(store.workspaces));
    expect(await getWorkspaceId("alice")).toBe(ids[0]);
  });

  it("does not write anything for a returning account", async () => {
    signIn("alice");
    await loadDashboard();
    store.transactions = 0;
    await loadDashboard();
    expect(store.transactions).toBe(0);
    expect(store.workspaces).toHaveLength(1);
  });

  it("keeps two new accounts in separate workspaces", async () => {
    const [alice, bob] = await Promise.all([
      bootstrapWorkspace("alice", "alice@example.test"),
      bootstrapWorkspace("bob", "bob@example.test"),
    ]);
    expect(alice).not.toBe(bob);
    expect(await getWorkspaceId("alice")).toBe(alice);
    expect(await getWorkspaceId("bob")).toBe(bob);
  });

  it("never recreates an account pending deletion, even with a session Supabase still accepts", async () => {
    signIn("alice");
    store.deleting.add("alice");
    const results = await Promise.allSettled([loadDashboard(), bootstrapWorkspace("alice", "alice@example.test")]);
    for (const result of results) {
      expect(result.status).toBe("rejected");
      expect(String((result as PromiseRejectedResult).reason)).toContain("REDIRECT:/account-deleted?id=deletion-alice");
    }
    expect(store.users.size).toBe(0);
    expect(store.workspaces).toHaveLength(0);
    expect(store.members).toHaveLength(0);
  });

  it("sees a deletion requested while it waited for the user's lock", async () => {
    // The request holds the lock, then commits its record before releasing it
    let release!: () => void;
    store.locks.set("alice", new Promise((resolve) => (release = resolve)));
    const waiting = bootstrapWorkspace("alice", "alice@example.test");
    await new Promise((resolve) => setTimeout(resolve, 5));
    store.deleting.add("alice");
    store.locks.delete("alice");
    release();
    await expect(waiting).rejects.toThrow("REDIRECT:/account-deleted");
    expect(store.workspaces).toHaveLength(0);
  });

  it("creates nothing for a signed-out visitor", async () => {
    signIn(null);
    await expect(DashboardPage()).rejects.toThrow("REDIRECT:/login");
    await expect(DashboardLayout({ children: null })).rejects.toThrow("REDIRECT:/login");
    expect(store.members).toHaveLength(0);
  });
});

it("every signed-in page can be a new account's first page", () => {
  const root = "app/(dashboard)";
  const pages = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => path.basename(file) === "page.tsx")
    .map((file) => path.join(root, file));
  expect(pages.length).toBeGreaterThan(5);
  // getWorkspaceId() throws when the layout has not created the workspace yet
  expect(pages.filter((page) => readFileSync(page, "utf8").includes("getWorkspaceId"))).toEqual([]);
});
