/**
 * Runs Counterparty against an isolated Supabase stack in Docker.
 *
 *   npm run local:start    start the containers and apply migrations
 *   npm run local:dev      run Next.js and the review worker
 *   npm run local:seed     add sample data to a local account
 *   npm run local:test     run the integration tests
 *   npm run local:status   show addresses and containers
 *   npm run local:stop     stop the containers and keep the data
 *   npm run local:reset    delete the local data and start again
 *
 * Addresses and keys come from the running containers each time. Nothing is read
 * from .env, and nothing is written to disk. See "Local development" in README.md.
 */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { assertLocalEnvironment, isLoopbackUrl } from "../lib/safety/environment";

const ROOT = path.resolve(__dirname, "..");
const PROJECT = "counterparty-local";
const NETWORK = "counterparty-local";
// Next.js redirects to localhost, and cookies set on 127.0.0.1 would not follow
const APP_URL = "http://localhost:3000";

type Env = NodeJS.ProcessEnv;

class LocalError extends Error {}

// The Supabase and Docker CLIs get almost nothing from the shell, so an exported
// SUPABASE_PROJECT_ID, access token, or DOCKER_HOST can't redirect them.
const toolEnv = {
  HOME: process.env.HOME,
  PATH: process.env.PATH,
  DO_NOT_TRACK: "1",
  SUPABASE_TELEMETRY_DISABLED: "1",
} as unknown as Env;

const docker = (...args: string[]) =>
  execFileSync("docker", args, { env: toolEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function supabase(args: string[], stdio: "inherit" | "pipe" = "inherit"): string {
  const result = spawnSync("supabase", ["--workdir", path.join(ROOT, "local"), "--network-id", NETWORK, ...args], {
    cwd: path.join(ROOT, "local"),
    env: toolEnv,
    encoding: "utf8",
    stdio: ["ignore", stdio, stdio],
  });
  if (result.error) throw new LocalError("The Supabase CLI is not installed. See README.md.");
  if (result.status !== 0) throw new LocalError(`supabase ${args[0]} failed.`);
  return result.stdout ?? "";
}

function assertLocalDocker(): void {
  let host: string;
  try {
    host = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}");
    docker("version", "--format", "{{.Server.Version}}");
  } catch {
    throw new LocalError("Docker is not running. Start Docker Desktop and try again.");
  }
  if (!host.startsWith("unix://")) throw new LocalError("Docker is set to a remote machine. Switch to the local context.");
}

// Ports published on this network bind to 127.0.0.1 instead of every address.
function ensureNetwork(): void {
  if (docker("network", "ls", "--filter", `name=^${NETWORK}$`, "--format", "{{.Name}}")) return;
  docker("network", "create", "--opt", "com.docker.network.bridge.host_binding_ipv4=127.0.0.1", NETWORK);
}

const containerIds = () =>
  docker("ps", "-q", "--filter", `label=com.supabase.cli.project=${PROJECT}`).split("\n").filter(Boolean);

function exposedPorts(): string[] {
  const ids = containerIds();
  if (ids.length === 0) throw new LocalError("The local stack is not running. Run npm run local:start.");
  const containers = JSON.parse(docker("inspect", ...ids)) as {
    Name: string;
    NetworkSettings: { Ports: Record<string, { HostIp: string; HostPort: string }[] | null> };
  }[];
  return containers.flatMap(({ Name, NetworkSettings }) =>
    Object.values(NetworkSettings.Ports)
      .flatMap((bindings) => bindings ?? [])
      .filter(({ HostIp }) => HostIp !== "127.0.0.1" && HostIp !== "::1")
      .map(({ HostIp, HostPort }) => `${Name.slice(1)} on ${HostIp || "every address"}:${HostPort}`)
  );
}

function assertLoopbackOnly(): void {
  const exposed = exposedPorts();
  if (exposed.length === 0) return;
  throw new LocalError(`These local services can be reached from other machines: ${exposed.join(", ")}.`);
}

// Every variable set in an env file, so that none of them can reach the app.
function envFileNames(): string[] {
  return [".env", ".env.local", ".env.development", ".env.development.local", ".env.production", ".env.production.local"]
    .map((file) => path.join(ROOT, file))
    .filter((file) => existsSync(file))
    .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/gm)].map((m) => m[1]));
}

// Variables that are already set win over env files in Next.js and Prisma.
function appEnv(): Env {
  const status = Object.fromEntries(
    supabase(["status", "-o", "env"], "pipe")
      .split("\n")
      .map((line) => line.match(/^([A-Z0-9_]+)="?(.*?)"?$/))
      .filter((match) => match !== null)
      .map((match) => [match[1], match[2]])
  );
  const { DB_URL, API_URL, PUBLISHABLE_KEY, SERVICE_ROLE_KEY, MAILPIT_URL } = status;
  if (!DB_URL || !API_URL || !PUBLISHABLE_KEY || !SERVICE_ROLE_KEY || !MAILPIT_URL) {
    throw new LocalError("The local stack did not report its addresses. Run npm run local:status.");
  }

  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(SUPABASE_|VERCEL|RAILWAY_|COUNTERPARTY_|DEMO_WORKSPACE_ID$)/.test(name))
  );
  const env = {
    ...inherited,
    ...Object.fromEntries(envFileNames().map((name) => [name, ""])),
    DATABASE_URL: DB_URL,
    DIRECT_URL: DB_URL,
    NEXT_PUBLIC_SUPABASE_URL: API_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE_KEY,
    ANTHROPIC_API_KEY: "local-mock-reviewer-only",
    MOCK_REVIEWER: "true",
    // Only ever on for the local stack. See "Account deletion" in docs/SECURITY.md.
    ACCOUNT_DELETION_ENABLED: "true",
    NEXT_TELEMETRY_DISABLED: "1",
    CHECKPOINT_DISABLE: "1",
    LOCAL_MAILPIT_URL: MAILPIT_URL,
  } as unknown as Env;

  assertLocalEnvironment("the local environment", env);
  if (!isLoopbackUrl(MAILPIT_URL)) throw new LocalError("Mailpit is not on this machine.");
  return env;
}

// Checks run again before each command, not only at startup.
function localEnv(): Env {
  assertLocalDocker();
  assertLoopbackOnly();
  return appEnv();
}

function run(command: string, args: string[], env: Env): void {
  const { status } = spawnSync(command, args, { cwd: ROOT, env, stdio: "inherit" });
  if (status !== 0) throw new LocalError(`${command} ${args.join(" ")} failed.`);
}

function start(): void {
  assertLocalDocker();
  ensureNetwork();
  supabase(["start"]);
  try {
    assertLoopbackOnly();
  } catch (error) {
    supabase(["stop"]);
    throw error;
  }
  const env = localEnv();
  run("npx", ["prisma", "migrate", "deploy"], env);
  console.log(`\nReady. Run npm run local:dev, then open ${APP_URL}\nEmail: ${env.LOCAL_MAILPIT_URL}\nStudio: http://127.0.0.1:54323`);
}

async function dev(): Promise<void> {
  const env = localEnv();
  const children: ChildProcess[] = [
    spawn("npx", ["next", "dev", "-H", "127.0.0.1", "-p", new URL(APP_URL).port], { cwd: ROOT, env, stdio: "inherit" }),
    spawn("npx", ["tsx", "scripts/review-worker.ts"], { cwd: ROOT, env, stdio: "inherit" }),
  ];
  const stopAll = () => children.forEach((child) => child.kill("SIGTERM"));
  process.on("SIGINT", stopAll);
  process.on("SIGTERM", stopAll);
  // If either one stops, stop the other
  await Promise.all(
    children.map((child) => new Promise<void>((resolve) => child.on("exit", () => (stopAll(), resolve()))))
  );
}

const COMMANDS: Record<string, () => void | Promise<void>> = {
  start,
  dev,
  seed: () => run("npx", ["prisma", "db", "seed"], localEnv()),
  test: () => run("npx", ["playwright", "test", "-c", "playwright.local.config.ts", ...process.argv.slice(3)], localEnv()),
  status: () => {
    assertLocalDocker();
    console.log(docker("ps", "--filter", `label=com.supabase.cli.project=${PROJECT}`, "--format", "table {{.Names}}\t{{.Status}}\t{{.Ports}}"));
    assertLoopbackOnly();
    const env = appEnv();
    console.log(`\nApp: ${APP_URL} (npm run local:dev)\nSupabase: ${env.NEXT_PUBLIC_SUPABASE_URL}\nEmail: ${env.LOCAL_MAILPIT_URL}\nStudio: http://127.0.0.1:54323`);
  },
  stop: () => {
    assertLocalDocker();
    supabase(["stop"]);
    console.log("Stopped. Your local data is kept for the next start.");
  },
  reset: () => {
    assertLocalDocker();
    supabase(["stop", "--no-backup"]);
    start();
  },
};

if (require.main === module) {
  const name = process.argv[2] ?? "";
  Promise.resolve()
    .then(() => {
      const command = COMMANDS[name];
      if (!command) throw new LocalError(`Usage: npm run local:<${Object.keys(COMMANDS).join("|")}>`);
      return command();
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
}
