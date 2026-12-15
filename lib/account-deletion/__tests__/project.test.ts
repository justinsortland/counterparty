import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const m = vi.hoisted(() => ({ queryRaw: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { $queryRaw: m.queryRaw } }));

import { checkAuthProject, checkProject, checkStorageProject, configuredRefs } from "../project";

const CREATED = "2026-12-14T07:22:55.528749Z";
const row = (overrides = {}) => ({ created_at: new Date("2026-12-14T07:22:55.528Z"), email: "a@example.test", ...overrides });
const authClient = (result: unknown) => ({ auth: { admin: { getUserById: vi.fn().mockResolvedValue(result) } } }) as never;
const found = { data: { user: { created_at: CREATED, email: "a@example.test" } }, error: null };
const missing = { data: { user: null }, error: { status: 404 } };
const failing = (status: number) => ({ data: { user: null }, error: { status } });

beforeEach(() => { m.queryRaw.mockClear(); m.queryRaw.mockImplementation(async () => []); });

// A database call that fails. Prisma's raw queries return a thenable, not a
// promise, which keeps Vitest from reporting the mock's own rejection.
const failWith = (error: Error) => m.queryRaw.mockImplementation(() => ({ then: (_: unknown, reject: (e: Error) => void) => reject(error) }));

describe("configuredRefs", () => {
  const jwt = (payload: object) => `x.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.y`;

  it("reads the project from each setting that names one", () => {
    expect(
      configuredRefs({
        NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co",
        DATABASE_URL: "postgresql://postgres.abc:pw@aws-0-us-east-2.pooler.supabase.com:6543/postgres",
        DIRECT_URL: "postgresql://postgres:pw@db.abc.supabase.co:5432/postgres",
        SUPABASE_SERVICE_ROLE_KEY: jwt({ ref: "abc", role: "service_role" }),
      })
    ).toEqual(["abc"]);
  });

  it("shows two projects when any setting differs", () => {
    expect(
      configuredRefs({
        NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY: jwt({ ref: "xyz", role: "service_role" }),
      }).sort()
    ).toEqual(["abc", "xyz"]);
  });

  it("finds nothing in local settings or sb_secret keys", () => {
    expect(
      configuredRefs({
        NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
        DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
        SUPABASE_SERVICE_ROLE_KEY: "sb_secret_abcdef",
      })
    ).toEqual([]);
  });

  it("refuses every step when the settings name two projects", async () => {
    const env = { NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co", DATABASE_URL: "postgresql://postgres.xyz:pw@h:6543/postgres" };
    expect(await checkProject(authClient(found), "u", env)).toEqual({ auth: "mismatch", storage: "mismatch" });
    expect(m.queryRaw).not.toHaveBeenCalled();
  });
});

describe("checkAuthProject", () => {
  it("is ok when the database and the Auth API describe the same user", async () => {
    m.queryRaw.mockResolvedValue([row()]);
    expect(await checkAuthProject(authClient(found), "u")).toBe("ok");
  });

  it("is ok when both say the user is gone", async () => {
    m.queryRaw.mockResolvedValue([]);
    expect(await checkAuthProject(authClient(missing), "u")).toBe("ok");
  });

  it("is a mismatch when the Auth API doesn't know a user the database has", async () => {
    m.queryRaw.mockResolvedValue([row()]);
    expect(await checkAuthProject(authClient(missing), "u")).toBe("mismatch");
  });

  it("is a mismatch when the user differs", async () => {
    m.queryRaw.mockResolvedValue([row({ created_at: new Date("2020-01-01T00:00:00Z") })]);
    expect(await checkAuthProject(authClient(found), "u")).toBe("mismatch");
    m.queryRaw.mockResolvedValue([row({ email: "b@example.test" })]);
    expect(await checkAuthProject(authClient(found), "u")).toBe("mismatch");
  });

  it("reads again when a concurrent deletion explains the disagreement", async () => {
    m.queryRaw.mockResolvedValueOnce([row()]).mockResolvedValueOnce([]);
    expect(await checkAuthProject(authClient(missing), "u")).toBe("ok");
  });

  it("treats a refused key as another project's", async () => {
    m.queryRaw.mockResolvedValue([row()]);
    expect(await checkAuthProject(authClient(failing(401)), "u")).toBe("mismatch");
    expect(await checkAuthProject(authClient(failing(403)), "u")).toBe("mismatch");
  });

  it("treats outages and the network as temporary", async () => {
    m.queryRaw.mockResolvedValue([row()]);
    for (const status of [0, 429, 500, 502, 503]) {
      expect(await checkAuthProject(authClient(failing(status)), "u")).toBe("unavailable");
    }
  });

  it("treats a database that can't read auth.users as needing attention", async () => {
    failWith(
      new Prisma.PrismaClientKnownRequestError("permission denied for schema auth", { code: "P2010", clientVersion: "6", meta: { code: "42501" } })
    );
    expect(await checkAuthProject(authClient(found), "u")).toBe("mismatch");
  });

  it("treats a lost database connection as temporary", async () => {
    failWith(new Error("Can't reach database server"));
    expect(await checkAuthProject(authClient(found), "u")).toBe("unavailable");
  });
});

describe("checkStorageProject", () => {
  const storageClient = (result: unknown) => ({ storage: { getBucket: vi.fn().mockResolvedValue(result) } }) as never;
  const bucket = { id: "artifacts", created_at: new Date("2026-12-13T03:20:59.556Z") };

  it("is ok when the bucket is the same one", async () => {
    m.queryRaw.mockResolvedValue([bucket]);
    expect(await checkStorageProject(storageClient({ data: { created_at: "2026-12-13T03:20:59.556Z" }, error: null }))).toBe("ok");
  });

  it("is a mismatch for another project's bucket, a missing one, or a refused key", async () => {
    m.queryRaw.mockResolvedValue([bucket]);
    expect(await checkStorageProject(storageClient({ data: { created_at: "2020-01-01T00:00:00Z" }, error: null }))).toBe("mismatch");
    expect(await checkStorageProject(storageClient({ data: null, error: { status: 404 } }))).toBe("mismatch");
    expect(await checkStorageProject(storageClient({ data: null, error: { status: 403 } }))).toBe("mismatch");
    m.queryRaw.mockResolvedValue([]);
    expect(await checkStorageProject(storageClient({ data: { created_at: "2026-12-13T03:20:59.556Z" }, error: null }))).toBe("mismatch");
  });

  it("needs attention, before any step, when the database can't read storage.objects", async () => {
    m.queryRaw.mockResolvedValueOnce([bucket]);
    const getBucket = vi.fn();
    failWith(
      new Prisma.PrismaClientKnownRequestError("permission denied for table objects", { code: "P2010", clientVersion: "6", meta: { code: "42501" } })
    );
    expect(await checkStorageProject({ storage: { getBucket } } as never)).toBe("mismatch");
    expect(getBucket).not.toHaveBeenCalled();
    expect(String(m.queryRaw.mock.calls[1][0].join("?"))).toContain("storage.objects");
  });

  it("is temporary when Storage can't be reached", async () => {
    m.queryRaw.mockResolvedValue([bucket]);
    expect(await checkStorageProject(storageClient({ data: null, error: { status: 503 } }))).toBe("unavailable");
    expect(await checkStorageProject(storageClient({ data: null, error: { name: "StorageUnknownError" } }))).toBe("unavailable");
  });
});
