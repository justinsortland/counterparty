import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { isHostedDeployment, isLoopbackUrl } from "@/lib/safety/environment";

// Used by Next.js and by the worker, so nothing here may import "server-only"
// or next/*. See "Account deletion" in docs/SECURITY.md.

export const DELETED_PATH = "/account-deleted";

type Client = Prisma.TransactionClient | typeof db;

export function pendingDeletion(userId: string, client: Client = db) {
  return client.accountDeletion.findUnique({ where: { userId }, select: { id: true } });
}

// The key bootstrapWorkspace has always used, so everything that writes a
// user's own row, and the deletion request, take turns.
export async function lockUser(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 0))`;
}

// Writes to the user's own row only while no deletion is pending. Returns null
// when one is, so scrubbed details can't be written back.
export function whileActive<T>(userId: string, write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T | null> {
  return db.$transaction(async (tx) => {
    await lockUser(tx, userId);
    if (await pendingDeletion(userId, tx)) return null;
    return write(tx);
  });
}

// Called by the worker right before a review is sent to Anthropic. The share
// lock waits for a deletion request that has locked the workspace, so a
// request either commits first and is seen here, or begins after this check.
export function workspaceBeingDeleted(workspaceId: string): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM workspaces WHERE id = ${workspaceId} FOR SHARE`;
    if (rows.length === 0) return true;
    const deletions = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM account_deletions WHERE ${workspaceId} = ANY("workspaceIds") LIMIT 1`;
    return deletions.length > 0;
  });
}

type Env = Record<string, string | undefined>;

// Requests are refused unless the flag is on and this is Vercel production or a
// machine whose services are all local. A preview never qualifies, whatever
// variables it inherited.
export function accountDeletionAllowed(env: Env = process.env, hosted = isHostedDeployment(env)): boolean {
  if (env.ACCOUNT_DELETION_ENABLED !== "true") return false;
  if (env.VERCEL || env.VERCEL_ENV) return env.VERCEL === "1" && env.VERCEL_ENV === "production" && hosted;
  if (hosted) return false;
  const local = (name: string) => Boolean(env[name]) && isLoopbackUrl(env[name]!);
  return local("DATABASE_URL") && local("NEXT_PUBLIC_SUPABASE_URL") && (!env.DIRECT_URL || local("DIRECT_URL"));
}
