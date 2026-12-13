import { existsSync } from "node:fs";
import path from "node:path";

// Stops commands run on a developer's machine from reaching a hosted database or
// Supabase project. Hosted deployments are unaffected. See "Safety checks" in
// README.md.

type Env = Record<string, string | undefined>;
type Machine = { platform: string; hasEnvFile: boolean };

const DATABASE_VARS = ["DATABASE_URL", "DIRECT_URL"];
const SUPABASE_VAR = "NEXT_PUBLIC_SUPABASE_URL";
const OVERRIDE = "COUNTERPARTY_ALLOW_REMOTE_HOST";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

const thisMachine = (): Machine => ({
  platform: process.platform,
  hasEnvFile: [".env", ".env.local"].some((file) => existsSync(path.join(process.cwd(), file))),
});

// The platform variables alone are not enough: they can be exported in a shell or
// copied into an env file by `vercel env pull`. Vercel and Railway also always run
// Linux, from a checkout without the git-ignored env files.
export function isHostedDeployment(env: Env = process.env, machine: Machine = thisMachine()): boolean {
  const vercel = env.VERCEL === "1";
  const railway = Boolean(env.RAILWAY_PROJECT_ID && env.RAILWAY_SERVICE_ID);
  return (vercel || railway) && machine.platform === "linux" && !machine.hasEnvFile;
}

// Returns the host a URL connects to, or null when that is unclear.
function hostOf(value: string): string | null {
  try {
    const url = new URL(value);
    // Postgres clients let these parameters replace the host in the URL
    if (url.searchParams.has("host") || url.searchParams.has("hostaddr")) return null;
    return url.hostname || null;
  } catch {
    return null;
  }
}

export function isLoopbackUrl(value: string): boolean {
  const host = hostOf(value);
  return host !== null && LOOPBACK.has(host);
}

// Throws unless every configured address is on this machine. Messages name the
// variable and never include its value.
export function assertLocalEnvironment(
  command: string,
  env: Env = process.env,
  machine: Machine = thisMachine()
): void {
  if (isHostedDeployment(env, machine)) return;

  const problems: string[] = [];
  for (const name of [...DATABASE_VARS, SUPABASE_VAR]) {
    const value = env[name]?.trim();
    if (!value) {
      if (name === "DATABASE_URL") problems.push(`${name} is not set`);
      continue;
    }
    if (isLoopbackUrl(value)) continue;
    const host = hostOf(value);
    if (host && env[OVERRIDE] === host) continue;
    problems.push(`${name} does not point to this machine`);
  }
  if (problems.length === 0) return;

  throw new Error(
    [
      `Refusing to run ${command}: ${problems.join("; ")}.`,
      "Use the isolated local environment instead: npm run local:start, then npm run local:dev.",
      `To use a hosted database on purpose, see "Safety checks" in README.md.`,
    ].join("\n")
  );
}

// These Prisma commands never connect to a database. Installs on Vercel, Railway,
// and CI depend on `generate` working without any settings.
const OFFLINE_PRISMA_COMMANDS = new Set(["generate", "validate", "format", "version", "help"]);

export function assertSafePrismaCommand(args: string[], env?: Env, machine?: Machine): void {
  const command = args.find((arg) => !arg.startsWith("-"));
  const offline = command ? OFFLINE_PRISMA_COMMANDS.has(command) : true;
  if (!offline) assertLocalEnvironment(`prisma ${command}`, env, machine);
}
