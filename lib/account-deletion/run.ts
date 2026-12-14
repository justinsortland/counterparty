import { randomUUID } from "node:crypto";
import type { AccountDeletion, Prisma } from "@prisma/client";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { db } from "@/lib/db";
import { lockUser } from "./state";
import { BUCKET, checkProject, checkStorageProject, storageErrorHealth } from "./project";

// Deletes an account in steps that can each be repeated: the Auth user, the
// database rows, then the files, with a last file sweep later on. The request
// runs them at once and the review worker retries whatever is left. See
// "Account deletion" in docs/SECURITY.md.

export const LEASE_MS = 10 * 60 * 1000;
export const FINAL_SWEEP_DELAY_MS = 15 * 60 * 1000;
export const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BACKOFF_MS = 60 * 60 * 1000;
const ATTENTION_AFTER_ATTEMPTS = 5;
const ATTENTION_AFTER_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const BATCH = 100;

// Problems a retry won't fix by itself. They are still retried, hourly, and
// logged as needing attention every time.
export const NEEDS_ATTENTION = ["CONFIG_MISMATCH", "WORKSPACE_NOW_SHARED", "WORKSPACE_STILL_EXISTS", "FILES_REMAIN"] as const;
export type FailureCode = (typeof NEEDS_ATTENTION)[number] | "AUTH_UNAVAILABLE" | "STORAGE_UNAVAILABLE" | "UNEXPECTED";

export class StepError extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
  }
}
class ClaimLost extends Error {}
class OutOfTime extends Error {}

const log = (message: string) => console.log(`[account-deletion] ${message}`);
const warn = (message: string) => console.error(`[account-deletion] ${message}`);

// Every call gives up after 30 seconds, well inside the claim, so a run that
// lost its claim can finish at most one call already under way.
export function deletionAdminClient(): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => {
        const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
        return fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
      },
    },
  });
}

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

export type RecordOutcome = { id: string } | { error: "shared_workspace" };

// The point of no return. Locks the user and their workspaces, records the
// deletion, scrubs the email and name, leaves workspaces others own, and
// drops queued reviews. Repeating it returns the same deletion.
export function recordDeletion(userId: string): Promise<RecordOutcome> {
  return db.$transaction(
    async (tx) => {
      await lockUser(tx, userId);
      const existing = await tx.accountDeletion.findUnique({ where: { userId }, select: { id: true } });
      if (existing) return existing;

      const memberships = await tx.workspaceMember.findMany({ where: { userId }, select: { workspaceId: true, role: true } });
      const ids = [...new Set(memberships.map((m) => m.workspaceId))].sort();
      if (ids.length > 0) await tx.$queryRaw`SELECT id FROM workspaces WHERE id = ANY(${ids}) ORDER BY id FOR UPDATE`;
      const everyone = await tx.workspaceMember.findMany({ where: { workspaceId: { in: ids } }, select: { workspaceId: true, userId: true } });

      const owned: string[] = [];
      const left: string[] = [];
      for (const { workspaceId, role } of memberships) {
        const shared = everyone.some((m) => m.workspaceId === workspaceId && m.userId !== userId);
        if (!shared) owned.push(workspaceId);
        else if (role === "OWNER") return { error: "shared_workspace" as const };
        else left.push(workspaceId);
      }

      // The row lock makes a stored-email refresh running now either finish
      // first and be overwritten here, or wait and then see the deletion.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
      const id = randomUUID();
      await tx.accountDeletion.create({ data: { id, userId, workspaceIds: [...new Set(owned)] } });
      await tx.user.updateMany({ where: { id: userId }, data: { email: `${userId}@deleted.invalid`, name: null } });
      await tx.workspaceMember.deleteMany({ where: { userId, workspaceId: { in: left } } });
      await tx.reviewJob.deleteMany({ where: { status: "QUEUED", submission: { workspaceId: { in: owned } } } });
      return { id };
    },
    { timeout: 15_000 }
  );
}

// ---------------------------------------------------------------------------
// Claims. Only the holder of the current token can write; anything it starts
// outside the database is idempotent and limited to what the record names.
// ---------------------------------------------------------------------------

type Claim = { record: AccountDeletion; token: string; deadline: number };

async function claim(id: string, deadline: number): Promise<Claim | null> {
  const token = randomUUID();
  const rows = await db.$queryRaw<AccountDeletion[]>`
    UPDATE account_deletions
    SET "claimToken" = ${token}, "claimExpiresAt" = now() + ${`${LEASE_MS} milliseconds`}::interval, attempts = attempts + 1
    WHERE id = ${id} AND ("claimExpiresAt" IS NULL OR "claimExpiresAt" < now())
    RETURNING *`;
  return rows[0] ? { record: rows[0], token, deadline } : null;
}

// Before each call to Auth or Storage: extends the claim, or stops if another
// run has taken it or the caller's time is up.
async function renew(c: Claim): Promise<void> {
  if (Date.now() > c.deadline) throw new OutOfTime();
  const { count } = await db.accountDeletion.updateMany({
    where: { id: c.record.id, claimToken: c.token },
    data: { claimExpiresAt: new Date(Date.now() + LEASE_MS) },
  });
  if (count === 0) throw new ClaimLost();
}

function fenced<T>(c: Claim, write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return db.$transaction(
    async (tx) => {
      const held = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM account_deletions WHERE id = ${c.record.id} AND "claimToken" = ${c.token} FOR UPDATE`;
      if (held.length === 0) throw new ClaimLost();
      return write(tx);
    },
    { timeout: 30_000 }
  );
}

const mark = (c: Claim, data: Prisma.AccountDeletionUpdateInput) =>
  fenced(c, (tx) => tx.accountDeletion.update({ where: { id: c.record.id }, data }));

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

async function deleteAuthUser(c: Claim, client: SupabaseClient): Promise<void> {
  await renew(c);
  const { error } = await client.auth.admin.deleteUser(c.record.userId);
  if (error && error.status !== 404) {
    throw new StepError(error.status === 401 || error.status === 403 ? "CONFIG_MISMATCH" : "AUTH_UNAVAILABLE");
  }
  // The Auth API and this database are one project, so the row is gone now
  const rows = await db.$queryRaw<{ id: string }[]>`SELECT id FROM auth.users WHERE id = ${c.record.userId}::uuid`;
  if (rows.length > 0) throw new StepError("CONFIG_MISMATCH");
  await mark(c, { authDeletedAt: new Date() });
}

async function deleteData(c: Claim): Promise<void> {
  const { userId } = c.record;
  await fenced(c, async (tx) => {
    const ids = [...c.record.workspaceIds].sort();
    const locked = ids.length
      ? await tx.$queryRaw<{ id: string }[]>`SELECT id FROM workspaces WHERE id = ANY(${ids}) ORDER BY id FOR UPDATE`
      : [];
    const existing = locked.map((w) => w.id);
    const members = await tx.workspaceMember.findMany({ where: { workspaceId: { in: existing } }, select: { userId: true } });
    if (members.some((m) => m.userId !== userId)) throw new StepError("WORKSPACE_NOW_SHARED");

    const workspaceId = { in: existing };
    await tx.reviewJob.deleteMany({ where: { submission: { workspaceId } } });
    await tx.reviewIssue.deleteMany({ where: { review: { workspaceId } } });
    await tx.review.deleteMany({ where: { workspaceId } });
    await tx.artifact.deleteMany({ where: { workspaceId } });
    await tx.submission.deleteMany({ where: { workspaceId } });
    await tx.submissionTemplate.deleteMany({ where: { workspaceId } });
    await tx.workspaceMember.deleteMany({ where: { OR: [{ workspaceId }, { userId }] } });
    await tx.workspace.deleteMany({ where: { id: workspaceId } });
    await tx.user.deleteMany({ where: { id: userId } });
    await tx.accountDeletion.update({ where: { id: c.record.id }, data: { dataDeletedAt: new Date() } });
  });
}

const filesIn = (workspaceId: string, limit = BATCH) =>
  db.$queryRaw<{ name: string }[]>`
    SELECT name FROM storage.objects
    WHERE bucket_id = ${BUCKET} AND starts_with(name, ${`${workspaceId}/`})
    ORDER BY name LIMIT ${limit}`;

// Removes every file under the folders of workspaces whose rows are gone.
// Listed from the database, which also sees files in subfolders, and checked
// there again after each batch. Returns how many files were removed.
async function clearFiles(c: Claim, client: SupabaseClient): Promise<number> {
  const ids = c.record.workspaceIds;
  const still = await db.workspace.count({ where: { id: { in: ids } } });
  if (still > 0) throw new StepError("WORKSPACE_STILL_EXISTS");

  let removed = 0;
  for (const workspaceId of ids) {
    for (;;) {
      const names = (await filesIn(workspaceId)).map((f) => f.name);
      if (names.length === 0) break;
      await renew(c);
      const { error } = await client.storage.from(BUCKET).remove(names);
      if (error) {
        const health = storageErrorHealth(error);
        throw new StepError(health === "unavailable" ? "STORAGE_UNAVAILABLE" : "CONFIG_MISMATCH");
      }
      const left = await db.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id = ${BUCKET} AND name = ANY(${names})`;
      if (left[0].n > 0) throw new StepError("FILES_REMAIN");
      removed += names.length;
    }
  }
  return removed;
}

// ---------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------

export type RunResult = "busy" | "pending" | "completed" | "purged" | "failed" | "claim_lost";

const backoff = (attempts: number) => Math.min(60_000 * 2 ** Math.max(attempts - 1, 0), MAX_BACKOFF_MS);
const needsAttention = (code: FailureCode | null) => code !== null && (NEEDS_ATTENTION as readonly string[]).includes(code);

async function release(c: Claim, data: Prisma.AccountDeletionUpdateManyMutationInput): Promise<boolean> {
  const { count } = await db.accountDeletion.updateMany({
    where: { id: c.record.id, claimToken: c.token },
    data: { ...data, claimToken: null, claimExpiresAt: null },
  });
  return count > 0;
}

function reportFailure(record: AccountDeletion, code: FailureCode) {
  const age = Date.now() - record.requestedAt.getTime();
  const attention = needsAttention(code) || record.attempts >= ATTENTION_AFTER_ATTEMPTS || age >= ATTENTION_AFTER_MS;
  warn(`${record.id} attempt ${record.attempts} failed: ${code}${attention ? " — NEEDS ATTENTION, see docs/SECURITY.md" : ", will retry"}`);
}

// Runs every step that is still due. `budgetMs` limits how long the run keeps
// starting calls to Auth or Storage; whatever is left goes to the worker.
export async function runDeletion(id: string, { budgetMs = LEASE_MS / 2 } = {}): Promise<RunResult> {
  const c = await claim(id, Date.now() + budgetMs);
  if (!c) return "busy";
  const { record } = c;
  log(`${id} claimed (attempt ${record.attempts})`);
  const client = deletionAdminClient();

  try {
    if (record.completedAt) return await purge(c, client);

    const health = await checkProject(client, record.userId);
    if (health.auth === "mismatch" || health.storage === "mismatch") throw new StepError("CONFIG_MISMATCH");

    let problem: FailureCode | null = null;
    if (!record.authDeletedAt) {
      if (health.auth === "ok") {
        await deleteAuthUser(c, client).catch((error) => {
          if (!(error instanceof StepError && error.code === "AUTH_UNAVAILABLE")) throw error;
          problem = "AUTH_UNAVAILABLE";
        });
      } else {
        problem = "AUTH_UNAVAILABLE";
      }
    }

    // The database step needs no other service, so it runs even when Auth is
    // unreachable. Nothing runs after a mismatch.
    let dataDeletedAt = record.dataDeletedAt;
    if (!dataDeletedAt) {
      await deleteData(c);
      dataDeletedAt = new Date();
    }

    let filesCleared = false;
    if (health.storage === "ok") {
      await clearFiles(c, client);
      filesCleared = true;
    } else {
      problem ??= "STORAGE_UNAVAILABLE";
    }

    const finalSweepAt = new Date(Math.max(record.requestedAt.getTime(), dataDeletedAt.getTime()) + FINAL_SWEEP_DELAY_MS);
    const now = new Date();
    if (!problem && filesCleared && now >= finalSweepAt) {
      if (!(await release(c, { completedAt: now, filesClearedAt: record.filesClearedAt ?? now, lastError: null, lastErrorAt: null }))) {
        throw new ClaimLost();
      }
      log(`${id} completed`);
      return "completed";
    }
    if (problem) {
      reportFailure(record, problem);
      await release(c, {
        lastError: problem,
        lastErrorAt: now,
        nextAttemptAt: new Date(now.getTime() + backoff(record.attempts)),
        ...(filesCleared && { filesClearedAt: record.filesClearedAt ?? now }),
      });
      return "pending";
    }
    await release(c, { filesClearedAt: record.filesClearedAt ?? now, lastError: null, lastErrorAt: null, nextAttemptAt: finalSweepAt });
    log(`${id} pending the final file sweep`);
    return "pending";
  } catch (error) {
    if (error instanceof ClaimLost) {
      log(`${id} claim lost to another run; stopping`);
      return "claim_lost";
    }
    if (error instanceof OutOfTime) {
      await release(c, { nextAttemptAt: new Date() });
      log(`${id} out of time; the worker continues`);
      return "pending";
    }
    const code: FailureCode = error instanceof StepError ? error.code : "UNEXPECTED";
    if (code === "UNEXPECTED") warn(`${id} unexpected error: ${error instanceof Error ? error.name : "unknown"}`);
    reportFailure(record, code);
    const now = new Date();
    const delay = needsAttention(code) ? MAX_BACKOFF_MS : backoff(record.attempts);
    await release(c, { lastError: code, lastErrorAt: now, nextAttemptAt: new Date(now.getTime() + delay) }).catch(() => {});
    return "failed";
  }
}

// 30 days after completion: checks the files once more, in case a Storage call
// still running elsewhere wrote one after the last sweep, then removes the record.
async function purge(c: Claim, client: SupabaseClient): Promise<RunResult> {
  const storage = await checkStorageProject(client);
  if (storage === "mismatch") throw new StepError("CONFIG_MISMATCH");
  if (storage === "unavailable") throw new StepError("STORAGE_UNAVAILABLE");
  const left = await db.user.count({ where: { id: c.record.userId } });
  if (left > 0) throw new StepError("WORKSPACE_STILL_EXISTS");
  const removed = await clearFiles(c, client);
  if (removed > 0) warn(`${c.record.id} reconciliation removed ${removed} file(s) left after completion`);
  await fenced(c, (tx) => tx.accountDeletion.delete({ where: { id: c.record.id } }));
  log(`${c.record.id} purged`);
  return "purged";
}

// ---------------------------------------------------------------------------
// The worker's sweep
// ---------------------------------------------------------------------------

export async function sweepAccountDeletions(): Promise<void> {
  const due = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM account_deletions
    WHERE (("completedAt" IS NULL AND "nextAttemptAt" <= now())
           OR "completedAt" <= now() - ${`${RETENTION_MS} milliseconds`}::interval)
      AND ("claimExpiresAt" IS NULL OR "claimExpiresAt" < now())
    ORDER BY "nextAttemptAt" LIMIT 20`;
  for (const { id } of due) await runDeletion(id, { budgetMs: LEASE_MS / 2 });
}

// Logged when the worker starts, so a deletion that keeps failing is visible
// even if nobody is watching the per-attempt messages.
export async function reportDeletions(): Promise<void> {
  const pending = await db.accountDeletion.findMany({
    where: { completedAt: null },
    select: { id: true, attempts: true, requestedAt: true, lastError: true },
  });
  const attention = pending.filter(
    (d) =>
      needsAttention(d.lastError as FailureCode | null) ||
      d.attempts >= ATTENTION_AFTER_ATTEMPTS ||
      Date.now() - d.requestedAt.getTime() >= ATTENTION_AFTER_MS
  );
  log(`${pending.length} deletion(s) pending`);
  if (attention.length > 0) {
    warn(`${attention.length} deletion(s) NEED ATTENTION: ${attention.map((d) => `${d.id} (${d.lastError ?? "slow"})`).join(", ")}`);
  }
}
