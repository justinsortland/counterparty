import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

import { accountDeletionAllowed } from "../state";

const LOCAL = {
  DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  DIRECT_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
};
const HOSTED = {
  DATABASE_URL: "postgresql://postgres.abc@aws-0-us-east-2.pooler.supabase.com:6543/postgres",
  NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co",
};

describe("accountDeletionAllowed", () => {
  it("is off unless the flag is exactly true", () => {
    for (const value of [undefined, "", "1", "TRUE", "yes", "false"]) {
      expect(accountDeletionAllowed({ ...LOCAL, ACCOUNT_DELETION_ENABLED: value }, false)).toBe(false);
    }
    expect(accountDeletionAllowed({ ...LOCAL, ACCOUNT_DELETION_ENABLED: "true" }, false)).toBe(true);
  });

  it("allows Vercel production only", () => {
    const on = { ...HOSTED, ACCOUNT_DELETION_ENABLED: "true", VERCEL: "1" };
    expect(accountDeletionAllowed({ ...on, VERCEL_ENV: "production" }, true)).toBe(true);
    expect(accountDeletionAllowed({ ...on, VERCEL_ENV: "preview" }, true)).toBe(false);
    expect(accountDeletionAllowed({ ...on, VERCEL_ENV: "development" }, true)).toBe(false);
    expect(accountDeletionAllowed({ ...on }, true)).toBe(false);
  });

  it("refuses a preview that inherited every production variable", () => {
    const inherited = { ...HOSTED, ACCOUNT_DELETION_ENABLED: "true", VERCEL: "1", VERCEL_ENV: "preview", NODE_ENV: "production" };
    expect(accountDeletionAllowed(inherited, true)).toBe(false);
  });

  it("refuses Vercel variables copied to another machine", () => {
    const copied = { ...LOCAL, ACCOUNT_DELETION_ENABLED: "true", VERCEL: "1", VERCEL_ENV: "production" };
    expect(accountDeletionAllowed(copied, false)).toBe(false);
  });

  it("refuses other hosts, such as the worker's", () => {
    expect(accountDeletionAllowed({ ...HOSTED, ACCOUNT_DELETION_ENABLED: "true", RAILWAY_PROJECT_ID: "p", RAILWAY_SERVICE_ID: "s" }, true)).toBe(false);
  });

  it("allows a developer machine only when every service is local", () => {
    const on = { ACCOUNT_DELETION_ENABLED: "true" };
    expect(accountDeletionAllowed({ ...on, ...HOSTED }, false)).toBe(false);
    expect(accountDeletionAllowed({ ...on, ...LOCAL, NEXT_PUBLIC_SUPABASE_URL: HOSTED.NEXT_PUBLIC_SUPABASE_URL }, false)).toBe(false);
    expect(accountDeletionAllowed({ ...on, ...LOCAL, DIRECT_URL: HOSTED.DATABASE_URL }, false)).toBe(false);
    expect(accountDeletionAllowed({ ...on, NEXT_PUBLIC_SUPABASE_URL: LOCAL.NEXT_PUBLIC_SUPABASE_URL }, false)).toBe(false);
  });
});
