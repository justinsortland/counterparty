import { beforeEach, describe, expect, it, vi } from "vitest";

// The steps' order and their failure branches, against a small stand-in for
// the database and Supabase. The real behavior, including locks and Storage,
// is covered against the local stack in e2e-local/account-deletion.spec.ts.

type Record = {
  id: string;
  userId: string;
  workspaceIds: string[];
  requestedAt: Date;
  authDeletedAt: Date | null;
  dataDeletedAt: Date | null;
  filesClearedAt: Date | null;
  completedAt: Date | null;
  attempts: number;
};

const s = vi.hoisted(() => ({
  record: null as Record | null,
  claimable: true,
  token: "",
  tokenValid: true,
  authRows: [] as string[],
  workspaces: [] as string[],
  members: [] as { workspaceId: string; userId: string }[],
  files: new Map<string, string[]>(),
  updates: [] as object[],
  deleted: [] as string[],
  health: { auth: "ok", storage: "ok" } as { auth: string; storage: string },
  storageHealth: "ok",
  deleteUser: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("../project", () => ({
  BUCKET: "artifacts",
  checkProject: async () => s.health,
  checkStorageProject: async () => s.storageHealth,
  storageErrorHealth: (error: { status?: number }) => (error.status && error.status >= 500 ? "unavailable" : "mismatch"),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { admin: { deleteUser: s.deleteUser } }, storage: { from: () => ({ remove: s.remove }) } }),
}));

vi.mock("@/lib/db", () => {
  const sql = (strings: TemplateStringsArray) => strings.join("?");
  const model = (name: string) => ({
    deleteMany: async () => {
      s.deleted.push(name);
      return { count: 0 };
    },
  });
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = sql(strings);
      if (text.includes("UPDATE account_deletions")) {
        if (!s.claimable || !s.record) return [];
        s.token = String(values[0]);
        s.record.attempts++;
        return [{ ...s.record }];
      }
      if (text.includes("FROM account_deletions WHERE id")) return s.tokenValid ? [{ id: s.record!.id }] : [];
      if (text.includes("FROM workspaces")) return s.workspaces.map((id) => ({ id }));
      if (text.includes("FROM auth.users")) return s.authRows.map((id) => ({ id }));
      if (text.includes("count(*)::int AS n FROM storage.objects")) {
        const names = values[1] as string[];
        const all = [...s.files.values()].flat();
        return [{ n: names.filter((n) => all.includes(n)).length }];
      }
      if (text.includes("FROM storage.objects")) return (s.files.get(String(values[1]).slice(0, -1)) ?? []).map((name) => ({ name }));
      throw new Error(`unexpected query: ${text}`);
    },
    accountDeletion: {
      update: async ({ data }: { data: object }) => {
        s.updates.push(data);
        Object.assign(s.record!, data);
      },
      updateMany: async ({ data }: { data: object }) => {
        if (!s.tokenValid) return { count: 0 };
        s.updates.push(data);
        return { count: 1 };
      },
      delete: async () => {
        s.deleted.push("accountDeletion");
      },
    },
    workspaceMember: {
      findMany: async () => s.members,
      deleteMany: async () => {
        s.deleted.push("workspaceMember");
      },
    },
    workspace: {
      count: async () => s.workspaces.length,
      deleteMany: async () => {
        s.deleted.push("workspace");
        s.workspaces = [];
      },
    },
    user: { count: async () => 0, deleteMany: model("user").deleteMany },
    reviewJob: model("reviewJob"),
    reviewIssue: model("reviewIssue"),
    review: model("review"),
    artifact: model("artifact"),
    submission: model("submission"),
    submissionTemplate: model("submissionTemplate"),
  };
  return { db: { ...tx, $transaction: async (run: (t: typeof tx) => Promise<unknown>) => run(tx) } };
});

import { FINAL_SWEEP_DELAY_MS, runDeletion } from "../run";

const longAgo = new Date(Date.now() - 2 * FINAL_SWEEP_DELAY_MS);
const last = () => s.updates[s.updates.length - 1] as { [key: string]: unknown };

beforeEach(() => {
  s.record = {
    id: "d1",
    userId: "u1",
    workspaceIds: ["w1"],
    requestedAt: new Date(),
    authDeletedAt: null,
    dataDeletedAt: null,
    filesClearedAt: null,
    completedAt: null,
    attempts: 0,
  };
  s.claimable = true;
  s.tokenValid = true;
  s.authRows = [];
  s.workspaces = ["w1"];
  s.members = [{ workspaceId: "w1", userId: "u1" }];
  s.files = new Map([["w1", ["w1/s1/a.pdf"]]]);
  s.updates = [];
  s.deleted = [];
  s.health = { auth: "ok", storage: "ok" };
  s.storageHealth = "ok";
  s.deleteUser.mockReset();
  s.deleteUser.mockResolvedValue({ error: null });
  s.remove.mockReset();
  s.remove.mockImplementation(async (names: string[]) => {
    for (const [ws, files] of s.files) s.files.set(ws, files.filter((f) => !names.includes(f)));
    return { error: null };
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("runDeletion", () => {
  it("does nothing while another run holds the claim", async () => {
    s.claimable = false;
    expect(await runDeletion("d1")).toBe("busy");
    expect(s.deleteUser).not.toHaveBeenCalled();
  });

  it("deletes Auth, then the database rows, then the files, and waits for the final sweep", async () => {
    expect(await runDeletion("d1")).toBe("pending");
    expect(s.deleteUser).toHaveBeenCalledWith("u1");
    expect(s.deleted).toEqual([
      "reviewJob",
      "reviewIssue",
      "review",
      "artifact",
      "submission",
      "submissionTemplate",
      "workspaceMember",
      "workspace",
      "user",
    ]);
    expect(s.remove).toHaveBeenCalledWith(["w1/s1/a.pdf"]);
    expect(last().nextAttemptAt).toBeInstanceOf(Date);
    expect((last().nextAttemptAt as Date).getTime()).toBeGreaterThan(Date.now() + FINAL_SWEEP_DELAY_MS - 5_000);
    expect(last().completedAt).toBeUndefined();
  });

  it("completes only on a sweep after the final sweep time", async () => {
    Object.assign(s.record!, { requestedAt: longAgo, authDeletedAt: longAgo, dataDeletedAt: longAgo });
    s.workspaces = [];
    s.files.set("w1", ["w1/late.pdf"]);
    expect(await runDeletion("d1")).toBe("completed");
    expect(s.remove).toHaveBeenCalledWith(["w1/late.pdf"]);
    expect(last().completedAt).toBeInstanceOf(Date);
  });

  it("does nothing at all on a configuration mismatch, and needs attention", async () => {
    for (const health of [{ auth: "mismatch", storage: "ok" }, { auth: "ok", storage: "mismatch" }]) {
      s.health = health;
      s.updates = [];
      expect(await runDeletion("d1")).toBe("failed");
      expect(s.deleteUser).not.toHaveBeenCalled();
      expect(s.deleted).toEqual([]);
      expect(s.remove).not.toHaveBeenCalled();
      expect(last().lastError).toBe("CONFIG_MISMATCH");
      expect((last().nextAttemptAt as Date).getTime()).toBeGreaterThan(Date.now() + 59 * 60_000);
    }
    expect(vi.mocked(console.error).mock.calls.some(([line]) => String(line).includes("NEEDS ATTENTION"))).toBe(true);
  });

  it("still deletes the data and files when Auth can't be reached, and retries Auth soon", async () => {
    s.health = { auth: "unavailable", storage: "ok" };
    expect(await runDeletion("d1")).toBe("pending");
    expect(s.deleteUser).not.toHaveBeenCalled();
    expect(s.deleted).toContain("user");
    expect(s.remove).toHaveBeenCalled();
    expect(last().lastError).toBe("AUTH_UNAVAILABLE");
    expect((last().nextAttemptAt as Date).getTime()).toBeLessThan(Date.now() + 5 * 60_000);
  });

  it("treats a failing Auth delete the same way", async () => {
    s.deleteUser.mockResolvedValue({ error: { status: 503 } });
    expect(await runDeletion("d1")).toBe("pending");
    expect(s.deleted).toContain("user");
    expect(last().lastError).toBe("AUTH_UNAVAILABLE");
    expect(s.updates.some((u) => "authDeletedAt" in u)).toBe(false);
  });

  it("counts an Auth user that is already gone as deleted", async () => {
    s.deleteUser.mockResolvedValue({ error: { status: 404 } });
    await runDeletion("d1");
    expect(s.updates.some((u) => "authDeletedAt" in u)).toBe(true);
  });

  it("stops when the Auth user is still in the database after the API deleted it", async () => {
    s.authRows = ["u1"];
    expect(await runDeletion("d1")).toBe("failed");
    expect(s.deleted).toEqual([]);
    expect(last().lastError).toBe("CONFIG_MISMATCH");
  });

  it("deletes the database rows but no files when Storage can't be reached", async () => {
    s.health = { auth: "ok", storage: "unavailable" };
    expect(await runDeletion("d1")).toBe("pending");
    expect(s.deleted).toContain("workspace");
    expect(s.remove).not.toHaveBeenCalled();
    expect(last().lastError).toBe("STORAGE_UNAVAILABLE");
  });

  it("deletes nothing in a workspace someone else has joined since the request", async () => {
    Object.assign(s.record!, { authDeletedAt: new Date() });
    s.members.push({ workspaceId: "w1", userId: "u2" });
    expect(await runDeletion("d1")).toBe("failed");
    expect(s.deleted).toEqual([]);
    expect(s.remove).not.toHaveBeenCalled();
    expect(last().lastError).toBe("WORKSPACE_NOW_SHARED");
  });

  it("never deletes files of a workspace that still exists", async () => {
    Object.assign(s.record!, { authDeletedAt: new Date(), dataDeletedAt: new Date() });
    expect(await runDeletion("d1")).toBe("failed");
    expect(s.remove).not.toHaveBeenCalled();
    expect(last().lastError).toBe("WORKSPACE_STILL_EXISTS");
  });

  it("needs attention when Storage says files were removed but they are still listed", async () => {
    s.remove.mockResolvedValue({ error: null });
    expect(await runDeletion("d1")).toBe("failed");
    expect(last().lastError).toBe("FILES_REMAIN");
  });

  it("stops without writing anything once another run has taken the claim", async () => {
    s.tokenValid = false;
    expect(await runDeletion("d1")).toBe("claim_lost");
    expect(s.deleteUser).not.toHaveBeenCalled();
    expect(s.deleted).toEqual([]);
    expect(s.updates).toEqual([]);
  });

  it("starts no call to Auth or Storage once its time is up, and hands the rest to the worker", async () => {
    expect(await runDeletion("d1", { budgetMs: -1 })).toBe("pending");
    expect(s.deleteUser).not.toHaveBeenCalled();
    expect(s.remove).not.toHaveBeenCalled();
    expect((last().nextAttemptAt as Date).getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("backs off temporary failures but never gives up", async () => {
    s.health = { auth: "unavailable", storage: "unavailable" };
    const delays: number[] = [];
    for (let i = 0; i < 9; i++) {
      Object.assign(s.record!, { dataDeletedAt: new Date() });
      s.workspaces = [];
      const before = Date.now();
      await runDeletion("d1");
      delays.push((last().nextAttemptAt as Date).getTime() - before);
    }
    expect(delays[1]).toBeGreaterThan(delays[0]);
    expect(Math.max(...delays)).toBeLessThanOrEqual(60 * 60_000 + 1_000);
    expect(delays.at(-1)).toBeGreaterThan(59 * 60_000);
  });
});

describe("purging a completed deletion after 30 days", () => {
  beforeEach(() => {
    Object.assign(s.record!, { requestedAt: longAgo, authDeletedAt: longAgo, dataDeletedAt: longAgo, completedAt: longAgo });
    s.workspaces = [];
    s.files = new Map();
  });

  it("checks the files once more, then removes the record", async () => {
    s.files.set("w1", ["w1/written-late.pdf"]);
    expect(await runDeletion("d1")).toBe("purged");
    expect(s.remove).toHaveBeenCalledWith(["w1/written-late.pdf"]);
    expect(s.deleted).toContain("accountDeletion");
    expect(vi.mocked(console.error).mock.calls.some(([line]) => String(line).includes("reconciliation removed 1"))).toBe(true);
  });

  it("keeps the record when Storage can't be checked", async () => {
    for (const health of ["unavailable", "mismatch"]) {
      s.storageHealth = health;
      expect(await runDeletion("d1")).toBe("failed");
      expect(s.deleted).not.toContain("accountDeletion");
    }
  });
});
