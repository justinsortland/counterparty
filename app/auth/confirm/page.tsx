import type { Metadata } from "next";
import { AuthCard, AuthFrame, TextLink } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/server";
import { confirmLink } from "./actions";
import { parseLink } from "./link";

// The token is in this page's address, so it must not leak through the Referer header
export const metadata: Metadata = { referrer: "no-referrer", robots: { index: false, follow: false } };

const COPY = {
  email: { title: "Confirm your email", description: "Press the button to finish creating your account.", button: "Confirm email" },
  recovery: { title: "Reset your password", description: "Press the button to choose a new password.", button: "Continue" },
  email_change: {
    title: "Confirm your email change",
    description: "Press the button to confirm. The change happens once both addresses are confirmed.",
    button: "Confirm change",
  },
};

async function UsedLink() {
  const {
    data: { user },
  } = await (await createClient()).auth.getUser();
  return (
    <AuthCard
      title="This link doesn't work"
      description={
        <>
          <p>It is invalid, expired, or already used.</p>
          {user && <p className="mt-2">You&apos;re signed in as <span className="font-medium text-zinc-700 break-all">{user.email}</span>.</p>}
        </>
      }
    >
      <div className="flex flex-col gap-1 text-sm">
        {user ? (
          <>
            <TextLink href="/dashboard">Go to the dashboard</TextLink>
            <TextLink href="/settings">Settings</TextLink>
          </>
        ) : (
          <>
            <TextLink href="/resend-confirmation">Resend confirmation email</TextLink>
            <TextLink href="/forgot-password">Reset your password</TextLink>
          </>
        )}
      </div>
    </AuthCard>
  );
}

export default async function ConfirmPage({
  searchParams,
}: {
  searchParams: Promise<{ token_hash?: string; type?: string; result?: string }>;
}) {
  const { token_hash, type, result } = await searchParams;

  if (result === "email_change_half") {
    return (
      <AuthFrame>
        <AuthCard
          title="One address confirmed"
          description="Now open the link we sent to your other address. Your email changes once both are confirmed."
        />
      </AuthFrame>
    );
  }

  const link = parseLink(type, token_hash);
  if (!link) {
    return (
      <AuthFrame>
        <UsedLink />
      </AuthFrame>
    );
  }

  const copy = COPY[link.type];
  return (
    <AuthFrame>
      <AuthCard title={copy.title} description={copy.description}>
        <form action={confirmLink}>
          <input type="hidden" name="type" value={link.type} />
          <input type="hidden" name="token_hash" value={link.tokenHash} />
          <Button type="submit" className="w-full">
            {copy.button}
          </Button>
        </form>
      </AuthCard>
    </AuthFrame>
  );
}
