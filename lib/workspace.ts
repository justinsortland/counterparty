import type { Prisma } from "@prisma/client";
import { redirect } from "next/navigation";
import { db } from "./db";
import { DELETED_PATH, pendingDeletion } from "./account-deletion/state";

// Oldest first, so an account that ended up with two workspaces always gets the
// same one.
const MEMBERSHIP = {
  orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  select: { workspaceId: true },
} satisfies Prisma.WorkspaceMemberFindFirstArgs;

export async function findWorkspaceId(
  userId: string,
  client: Prisma.TransactionClient = db
): Promise<string | null> {
  const member = await client.workspaceMember.findFirst({ where: { userId }, ...MEMBERSHIP });
  return member?.workspaceId ?? null;
}

// An account pending deletion can't read or change anything, even with a
// session that Supabase still accepts.
export function redirectIfDeleting(deletion: { id: string } | null | undefined): void {
  if (deletion) redirect(`${DELETED_PATH}?id=${deletion.id}`);
}

export async function refuseIfDeleting(userId: string): Promise<void> {
  redirectIfDeleting(await pendingDeletion(userId));
}

export async function getWorkspaceId(userId: string): Promise<string> {
  const [deletion, member] = await Promise.all([
    pendingDeletion(userId),
    db.workspaceMember.findFirst({ where: { userId }, ...MEMBERSHIP }),
  ]);
  redirectIfDeleting(deletion);
  if (!member) throw new Error("No workspace membership");
  return member.workspaceId;
}

export async function getMembership(userId: string) {
  const [deletion, member] = await Promise.all([
    pendingDeletion(userId),
    db.workspaceMember.findFirst({
      where: { userId },
      orderBy: MEMBERSHIP.orderBy,
      select: { workspaceId: true, role: true, workspace: { select: { name: true } } },
    }),
  ]);
  redirectIfDeleting(deletion);
  if (!member) throw new Error("No workspace membership");
  return member;
}
