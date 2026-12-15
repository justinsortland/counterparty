import type { Metadata } from "next";
import { db } from "@/lib/db";
import { AuthCard, AuthFrame, TextLink } from "@/components/auth/auth-ui";
import { CopyStatusLink } from "./copy-status-link";

// The address is the status link, so it is never sent on to another page.
export const metadata: Metadata = { title: "Account deletion", robots: { index: false }, referrer: "no-referrer" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The link's id is a random UUID, so the page shows the status of one deletion
// to whoever was given the link, and nothing about the account itself.
async function statusOf(id: string | undefined) {
  if (!id || !UUID.test(id)) return null;
  const deletion = await db.accountDeletion.findUnique({
    where: { id },
    select: { authDeletedAt: true, dataDeletedAt: true, completedAt: true },
  });
  if (!deletion) return null;
  if (deletion.completedAt) return "completed";
  if (deletion.authDeletedAt || deletion.dataDeletedAt) return "pending";
  return "requested";
}

const COPY = {
  requested: {
    title: "Deletion requested",
    body: "We received your request and signed you out. Your account can no longer be used. Removing your sign-in and data hasn't finished yet, and continues automatically. You don't need to do anything.",
  },
  pending: {
    title: "Deletion in progress",
    body: "Your account can no longer be used. Part of your account and data has been removed, and the rest is being removed automatically. You don't need to do anything.",
  },
  completed: {
    title: "Account deleted",
    body: "Your account, its workspace, and everything in it have been deleted.",
  },
} as const;

export default async function AccountDeletedPage({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const { id } = await searchParams;
  const status = await statusOf(id);

  if (!status) {
    return (
      <AuthFrame>
        <AuthCard
          title="No deletion found"
          description={
            <div className="space-y-2">
              <p>This status link has expired or isn&apos;t valid.</p>
              <p>
                Status links stop working 30 days after a deletion finishes, when we remove its record. A deletion that was requested is
                never cancelled, so an expired link doesn&apos;t mean the account still exists.
              </p>
            </div>
          }
        >
          <TextLink href="/">Go to the home page</TextLink>
        </AuthCard>
      </AuthFrame>
    );
  }

  const { title, body } = COPY[status];
  return (
    <AuthFrame>
      <AuthCard title={title} description={<p role="status">{body}</p>}>
        <div className="space-y-4 text-sm text-zinc-700">
          {status !== "completed" && <CopyStatusLink id={id!} />}
          <p>
            Copies can remain for a while in database backups until they expire, in records of past sign-ins, and with Anthropic, which processed
            documents sent for review under its own retention terms.
          </p>
          <p>You can sign up again with the same email address. It starts a new, empty account.</p>
          <TextLink href="/">Go to the home page</TextLink>
        </div>
      </AuthCard>
    </AuthFrame>
  );
}
