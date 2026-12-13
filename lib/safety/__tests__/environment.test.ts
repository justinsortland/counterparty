import { describe, expect, it } from "vitest";
import { assertLocalEnvironment, assertSafePrismaCommand, isHostedDeployment, isLoopbackUrl } from "../environment";

const REMOTE_DB = "postgresql://postgres.ref:hunter2@pooler.example.test:5432/postgres";
const LOCAL = {
  DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  DIRECT_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
};
const REMOTE = { DATABASE_URL: REMOTE_DB, DIRECT_URL: REMOTE_DB, NEXT_PUBLIC_SUPABASE_URL: "https://ref.example.test" };
const VERCEL = { VERCEL: "1" };
const RAILWAY = { RAILWAY_PROJECT_ID: "p", RAILWAY_SERVICE_ID: "s" };
const mac = { platform: "darwin", hasEnvFile: true };
const macWithoutFile = { platform: "darwin", hasEnvFile: false };
const server = { platform: "linux", hasEnvFile: false };

describe("assertLocalEnvironment", () => {
  it("allows addresses on this machine", () => {
    expect(() => assertLocalEnvironment("test", LOCAL, mac)).not.toThrow();
  });

  it.each(Object.keys(REMOTE))("refuses when only %s is remote", (name) => {
    const env = { ...LOCAL, [name]: REMOTE[name as keyof typeof REMOTE] };
    expect(() => assertLocalEnvironment("test", env, mac)).toThrow(`${name} does not point to this machine`);
  });

  it("refuses remote values inherited from the shell when there is no env file", () => {
    expect(() => assertLocalEnvironment("test", REMOTE, macWithoutFile)).toThrow("Refusing to run test");
  });

  it("refuses when no database is configured", () => {
    expect(() => assertLocalEnvironment("test", {}, macWithoutFile)).toThrow("DATABASE_URL is not set");
    expect(() => assertLocalEnvironment("test", { DATABASE_URL: " " }, mac)).toThrow("DATABASE_URL is not set");
  });

  it.each([
    "postgresql://u:p@127.0.0.1/db?host=pooler.example.test",
    "postgresql://u:p@127.0.0.1/db?hostaddr=203.0.113.5",
    "postgresql://u:p@127.0.0.1.example.test/db",
    "postgresql://127.0.0.1:x@pooler.example.test/db",
    "postgresql://u:p@0.0.0.0/db",
    "not a url",
  ])("does not mistake %s for a local address", (url) => {
    expect(isLoopbackUrl(url)).toBe(false);
  });

  it("never prints a value", () => {
    try {
      assertLocalEnvironment("test", REMOTE, mac);
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toMatch(/hunter2|example\.test/);
    }
  });

  it("allows a remote host only when the override names it exactly", () => {
    const env = { DATABASE_URL: REMOTE_DB, DIRECT_URL: REMOTE_DB };
    const run = (value: string) => () =>
      assertLocalEnvironment("test", { ...env, COUNTERPARTY_ALLOW_REMOTE_HOST: value }, mac);
    expect(run("pooler.example.test")).not.toThrow();
    for (const value of ["1", "true", "example.test", ""]) expect(run(value)).toThrow();
  });
});

describe("hosted deployments", () => {
  it.each([["Vercel", VERCEL], ["Railway", RAILWAY]])("leaves %s alone", (_name, marker) => {
    expect(() => assertLocalEnvironment("npm run worker", { ...REMOTE, ...marker }, server)).not.toThrow();
  });

  it.each([["VERCEL", VERCEL], ["RAILWAY", RAILWAY]])("ignores %s variables on a developer's machine", (_name, marker) => {
    for (const machine of [mac, macWithoutFile, { platform: "linux", hasEnvFile: true }]) {
      expect(isHostedDeployment(marker, machine)).toBe(false);
      expect(() => assertLocalEnvironment("test", { ...REMOTE, ...marker }, machine)).toThrow();
    }
  });

  it("does not treat any other Linux machine as hosted", () => {
    expect(() => assertLocalEnvironment("test", REMOTE, server)).toThrow();
  });
});

describe("assertSafePrismaCommand", () => {
  it.each([["generate"], ["validate"], ["format"], ["--version"], []])("runs `prisma %s` without settings", (...args) => {
    expect(() => assertSafePrismaCommand(args, {}, server)).not.toThrow();
  });

  it.each([["migrate", "deploy"], ["migrate", "reset", "--force"], ["db", "push"], ["db", "seed"], ["studio"]])(
    "checks `prisma %s`",
    (...args) => {
      expect(() => assertSafePrismaCommand(args, REMOTE, mac)).toThrow("Refusing to run prisma");
      expect(() => assertSafePrismaCommand(["--schema=x", ...args], REMOTE, mac)).toThrow();
      expect(() => assertSafePrismaCommand(args, LOCAL, mac)).not.toThrow();
    }
  );
});
