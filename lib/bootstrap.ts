import { db } from "./db";
import { findWorkspaceId } from "./workspace";
import { releaseEmail } from "./users";

// Returns the user's workspace, creating it on their first visit. Next.js renders
// a layout and its page in parallel, so pages call this too instead of assuming
// the layout has already run.
export async function bootstrapWorkspace(
  userId: string,
  email: string,
  name?: string | null
): Promise<string> {
  const existing = await findWorkspaceId(userId);
  if (existing) return existing;

  const workspaceName =
    email.split("@")[0].replace(/[._-]/g, " ") + "'s workspace";

  return db.$transaction(async (tx) => {
    // Concurrent first requests for the same user take turns. The lock is released
    // when the transaction ends.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 0))`;

    // Another request may have created the workspace while this one waited.
    const created = await findWorkspaceId(userId, tx);
    if (created) return created;

    await releaseEmail(tx, userId, email);
    await tx.user.upsert({
      where: { id: userId },
      update: { email },
      create: { id: userId, email, name: name ?? null },
    });

    const workspace = await tx.workspace.create({
      data: { name: workspaceName },
    });

    await tx.workspaceMember.create({
      data: {
        workspaceId: workspace.id,
        userId,
        role: "OWNER",
      },
    });

    return workspace.id;
  });
}
