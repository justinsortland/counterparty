import type { Metadata } from "next";
import { AuthCard, AuthFrame, TextLink } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { confirmLink } from "./actions";
import { parseLink } from "./link";

// The token is in this page's address, so it must not leak through the Referer header
export const metadata: Metadata = { referrer: "no-referrer", robots: { index: false, follow: false } };

const COPY = {
  email: { title: "Confirm your email", description: "Press the button to finish creating your account.", button: "Confirm email" },
  recovery: { title: "Reset your password", description: "Press the button to choose a new password.", button: "Continue" },
};

export default async function ConfirmPage({
  searchParams,
}: {
  searchParams: Promise<{ token_hash?: string; type?: string }>;
}) {
  const { token_hash, type } = await searchParams;
  const link = parseLink(type, token_hash);

  if (!link) {
    return (
      <AuthFrame>
        <AuthCard title="This link doesn't work" description="It may have been copied incompletely. Request a new one.">
          <div className="flex flex-col gap-1 text-sm">
            <TextLink href="/resend-confirmation">Resend confirmation email</TextLink>
            <TextLink href="/forgot-password">Reset your password</TextLink>
          </div>
        </AuthCard>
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
