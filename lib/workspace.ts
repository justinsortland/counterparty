import type { Prisma } from "@prisma/client";
import { db } from "./db";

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

export async function getWorkspaceId(userId: string): Promise<string> {
  const member = await db.workspaceMember.findFirstOrThrow({ where: { userId }, ...MEMBERSHIP });
  return member.workspaceId;
}
