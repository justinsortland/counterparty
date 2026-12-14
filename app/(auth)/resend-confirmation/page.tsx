import { AuthCard, TextLink } from "@/components/auth/auth-ui";
import { ResendConfirmation } from "@/components/auth/resend-confirmation";

export default function ResendConfirmationPage() {
  return (
    <AuthCard
      title="Resend confirmation email"
      description="Enter the address you signed up with and we'll send a new confirmation link."
    >
      <ResendConfirmation />
      <div className="mt-6 border-t border-zinc-100 pt-4 text-sm text-zinc-600">
        <TextLink href="/login">Back to sign in</TextLink>
      </div>
    </AuthCard>
  );
}
