import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { bootstrapWorkspace } from "@/lib/bootstrap";
import { db } from "@/lib/db";
import { getMembership } from "@/lib/workspace";
import { Notice } from "@/components/auth/auth-ui";
import { accountDeletionAllowed } from "@/lib/account-deletion/state";
import { ChangeEmailForm, ChangePasswordForm, DeleteAccountForm, DisplayNameForm, WorkspaceNameForm } from "./forms";

const NOTICES: Record<string, string> = {
  email_changed: "Your email address was changed.",
};

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={`${title}-heading`} className="rounded-lg border border-zinc-200 bg-white p-4 sm:p-6">
      <h2 id={`${title}-heading`} className="text-base font-semibold text-zinc-900">
        {title}
      </h2>
      {description && <p className="mt-1 text-sm text-zinc-600">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  await bootstrapWorkspace(user.id, user.email!, user.user_metadata?.name);
  const [profile, membership, { notice }] = await Promise.all([
    db.user.findUnique({ where: { id: user.id }, select: { name: true } }),
    getMembership(user.id),
    searchParams,
  ]);
  const email = user.email ?? "";

  return (
    <div className="px-4 py-6 sm:p-8">
      <h1 className="mb-6 text-lg font-semibold text-zinc-900">Settings</h1>

      <div className="max-w-xl space-y-6">
        {notice && NOTICES[notice] && <Notice tone="success">{NOTICES[notice]}</Notice>}

        <Section title="Profile">
          <DisplayNameForm name={profile?.name ?? ""} />
        </Section>

        <Section title="Workspace">
          {membership.role === "OWNER" ? (
            <WorkspaceNameForm name={membership.workspace.name} />
          ) : (
            <p className="text-sm text-zinc-700">
              <span className="font-medium text-zinc-900">{membership.workspace.name}</span>
              <br />
              Only the workspace owner can rename it.
            </p>
          )}
        </Section>

        <Section title="Email" description={`Signed in as ${email}.`}>
          {user.new_email && (
            <div className="mb-4">
              <Notice tone="info">
                Waiting for confirmation of <span className="font-medium break-all">{user.new_email}</span>. Open the links sent to
                both addresses to finish, or start a new change below.
              </Notice>
            </div>
          )}
          <ChangeEmailForm email={email} />
        </Section>

        <Section title="Password" description="Changing it signs you out on your other devices.">
          <ChangePasswordForm email={email} />
        </Section>

        {accountDeletionAllowed() && (
          <section aria-labelledby="danger-zone-heading" className="mt-10 rounded-lg border border-red-200 bg-white p-4 sm:p-6">
            <h2 id="danger-zone-heading" className="text-base font-semibold text-red-800">
              Danger zone
            </h2>
            <div className="mt-2 space-y-3 text-sm text-zinc-700">
              <p>
                Deleting your account is <strong>permanent and can&apos;t be undone</strong>. It starts as soon as you confirm, and you are
                signed out everywhere at once.
              </p>
              <div>
                <p className="font-medium text-zinc-900">What is deleted</p>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  <li>Your sign-in, email address, and display name</li>
                  <li>
                    {membership.role === "OWNER" ? "Your workspace" : "Workspaces only you belong to"}, with every submission, uploaded
                    file, extracted document text, review, issue, and template in it
                  </li>
                  <li>Reviews waiting to run. A review already running finishes, and its result is deleted.</li>
                </ul>
              </div>
              <p>In a workspace other people own, only your membership is removed and their data stays.</p>
              <p>
                Copies can remain for a while after deletion: in database backups until they expire, in records of past sign-ins, and with
                Anthropic, which processed documents sent for review under its own retention terms. You can sign up again with the same email
                address, as a new, empty account.
              </p>
            </div>
            <div className="mt-4">
              <DeleteAccountForm email={email} />
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
