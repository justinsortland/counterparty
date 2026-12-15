import type { SupabaseClient } from "@supabase/supabase-js";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";

// Before anything is deleted through Supabase Auth or Storage, the database the
// app uses and the Supabase project its keys reach must be the same project.
// "mismatch" stops every step of a deletion. "unavailable" is temporary and
// skips only the step that needs that service.

export type Health = "ok" | "mismatch" | "unavailable";
export type ProjectHealth = { auth: Health; storage: Health };

export const BUCKET = "artifacts";

type Env = Record<string, string | undefined>;

function refFromJwt(key: string): string | null {
  const parts = key.split(".");
  if (parts.length !== 3) return null;
  try {
    const ref = JSON.parse(Buffer.from(parts[1], "base64url").toString()).ref;
    return typeof ref === "string" ? ref : null;
  } catch {
    return null;
  }
}

function refFromDatabaseUrl(value: string): string | null {
  try {
    const url = new URL(value);
    const user = decodeURIComponent(url.username).match(/^postgres\.([a-z0-9]+)$/)?.[1];
    const host = url.hostname.match(/^db\.([a-z0-9]+)\.supabase\.co$/)?.[1];
    return user ?? host ?? null;
  } catch {
    return null;
  }
}

function refFromSupabaseUrl(value: string): string | null {
  try {
    return new URL(value).hostname.match(/^([a-z0-9]+)\.supabase\.co$/)?.[1] ?? null;
  } catch {
    return null;
  }
}

// Project IDs that can be read from the configuration. Keys in the sb_secret_
// format carry none, so the live checks below are what decides.
export function configuredRefs(env: Env = process.env): string[] {
  const refs = [
    env.NEXT_PUBLIC_SUPABASE_URL && refFromSupabaseUrl(env.NEXT_PUBLIC_SUPABASE_URL),
    env.DATABASE_URL && refFromDatabaseUrl(env.DATABASE_URL),
    env.DIRECT_URL && refFromDatabaseUrl(env.DIRECT_URL),
    env.SUPABASE_SERVICE_ROLE_KEY && refFromJwt(env.SUPABASE_SERVICE_ROLE_KEY),
  ];
  return [...new Set(refs.filter((ref): ref is string => Boolean(ref)))];
}

const isPermissionError = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && /42501|permission denied/i.test(`${error.code} ${error.message}`);

// 404 means missing. A refused key means another project's key. Anything else
// that fails, including the network, is temporary.
function classifyStatus(status: number | undefined): "missing" | Health {
  if (status === 404) return "missing";
  if (status === 401 || status === 403) return "mismatch";
  if (status === undefined || status === 0 || status === 408 || status === 429 || status >= 500) return "unavailable";
  return "mismatch";
}

const sameInstant = (a: Date, b: string | Date) => a.getTime() === new Date(b).getTime();

async function authOnce(client: SupabaseClient, userId: string): Promise<Health | "disagree"> {
  let rows: { created_at: Date; email: string | null }[];
  try {
    rows = await db.$queryRaw`SELECT created_at, email FROM auth.users WHERE id = ${userId}::uuid`;
  } catch (error) {
    return isPermissionError(error) ? "mismatch" : "unavailable";
  }
  const { data, error } = await client.auth.admin.getUserById(userId);
  let api: { created_at: string; email?: string } | null = data?.user ?? null;
  if (error) {
    const kind = classifyStatus(error.status);
    if (kind !== "missing") return kind;
    api = null;
  }
  const row = rows[0];
  if (!row && !api) return "ok";
  if (!row || !api) return "disagree";
  return sameInstant(row.created_at, api.created_at) && (row.email ?? null) === (api.email ?? null) ? "ok" : "mismatch";
}

// A deletion running at the same moment can remove the user between the two
// reads, so a disagreement is read once more before it counts.
export async function checkAuthProject(client: SupabaseClient, userId: string): Promise<Health> {
  const first = await authOnce(client, userId);
  if (first !== "disagree") return first;
  const second = await authOnce(client, userId);
  return second === "disagree" ? "mismatch" : second;
}

export async function checkStorageProject(client: SupabaseClient): Promise<Health> {
  let rows: { id: string; created_at: Date | null }[];
  try {
    rows = await db.$queryRaw`SELECT id, created_at FROM storage.buckets WHERE id = ${BUCKET}`;
    // The files step lists files here. Without this, a role that can't read
    // them would let Auth and data go, then fail at the files.
    await db.$queryRaw`SELECT 1 FROM storage.objects WHERE bucket_id = ${BUCKET} LIMIT 1`;
  } catch (error) {
    return isPermissionError(error) ? "mismatch" : "unavailable";
  }
  const { data, error } = await client.storage.getBucket(BUCKET);
  if (error) {
    const kind = classifyStatus((error as { status?: number }).status);
    return kind === "missing" ? "mismatch" : kind;
  }
  const row = rows[0];
  if (!row || !data || !row.created_at || !data.created_at) return "mismatch";
  return sameInstant(row.created_at, data.created_at) ? "ok" : "mismatch";
}

export async function checkProject(client: SupabaseClient, userId: string, env: Env = process.env): Promise<ProjectHealth> {
  if (configuredRefs(env).length > 1) return { auth: "mismatch", storage: "mismatch" };
  const [auth, storage] = await Promise.all([checkAuthProject(client, userId), checkStorageProject(client)]);
  return { auth, storage };
}

export const storageErrorHealth = (error: unknown): Health => {
  const kind = classifyStatus((error as { status?: number } | null)?.status);
  return kind === "missing" ? "mismatch" : kind;
};
