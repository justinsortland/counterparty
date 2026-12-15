import type { Prisma } from "@prisma/client";
import { db } from "./db";
import { createAdminClient } from "./supabase/admin";
import { lockUser, pendingDeletion } from "./account-deletion/state";

const MAX_CHAIN = 3;

// users.email copies the address from Supabase Auth, which keeps addresses
// unique. A copy goes stale when an account's email changes and the account
// hasn't loaded a page since, and the unique index would then stop another
// account from taking the old address. So before a row takes an address, any
// other row still holding it is refreshed from Supabase Auth.
export async function releaseEmail(tx: Prisma.TransactionClient, userId: string, email: string, depth = 0): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`user-email:${email}`}, 0))`;
  const holder = await tx.user.findFirst({ where: { email, NOT: { id: userId } }, select: { id: true } });
  if (!holder) return;
  if (depth >= MAX_CHAIN) throw new Error("Could not refresh stale user emails");

  // Waits for a deletion request that is scrubbing this row, then sees it
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${holder.id} FOR UPDATE`;
  if (await pendingDeletion(holder.id, tx)) {
    await tx.user.update({ where: { id: holder.id }, data: { email: `${holder.id}@deleted.invalid`, name: null } });
    return;
  }

  const { data, error } = await createAdminClient().auth.admin.getUserById(holder.id);
  if (error && error.status !== 404) throw new Error("Could not read the account from Supabase Auth");
  const current = data?.user?.email;
  if (current === email) throw new Error("Two accounts have the same email in Supabase Auth");

  // An account deleted from Supabase Auth outside the app keeps its row, with
  // an address that can't belong to anyone
  const replacement = current || `${holder.id}@deleted.invalid`;
  await releaseEmail(tx, holder.id, replacement, depth + 1);
  await tx.user.update({ where: { id: holder.id }, data: { email: replacement } });
}

// Does nothing for an account pending deletion, whose stored email was scrubbed.
export async function syncUserEmail(userId: string, email: string): Promise<void> {
  await db.$transaction(async (tx) => {
    await lockUser(tx, userId);
    if (await pendingDeletion(userId, tx)) return;
    await releaseEmail(tx, userId, email);
    await tx.user.update({ where: { id: userId }, data: { email } });
  });
}
