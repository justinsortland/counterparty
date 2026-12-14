import { db } from "./db";
import { findWorkspaceId, redirectIfDeleting } from "./workspace";
import { releaseEmail } from "./users";
import { lockUser, pendingDeletion } from "./account-deletion/state";

// Returns the user's workspace, creating it on their first visit. Next.js renders
// a layout and its page in parallel, so pages call this too instead of assuming
// the layout has already run. An account pending deletion is never recreated.
export async function bootstrapWorkspace(
  userId: string,
  email: string,
  name?: string | null
): Promise<string> {
  const [deletion, existing] = await Promise.all([pendingDeletion(userId), findWorkspaceId(userId)]);
  redirectIfDeleting(deletion);
  if (existing) return existing;

  const workspaceName =
    email.split("@")[0].replace(/[._-]/g, " ") + "'s workspace";

  const result = await db.$transaction(async (tx) => {
    // Concurrent first requests for the same user take turns, and so does a
    // deletion request. The lock is released when the transaction ends.
    await lockUser(tx, userId);

    const deletion = await pendingDeletion(userId, tx);
    if (deletion) return { deletion };

    // Another request may have created the workspace while this one waited.
    const created = await findWorkspaceId(userId, tx);
    if (created) return { workspaceId: created };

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

    return { workspaceId: workspace.id };
  });

  if ("deletion" in result) {
    redirectIfDeleting(result.deletion);
    throw new Error("unreachable");
  }
  return result.workspaceId;
}
