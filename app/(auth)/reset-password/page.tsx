import { createClient } from "@/lib/supabase/server";
import { recoveryUser } from "@/lib/auth/recovery";
import { AuthCard, TextLink } from "@/components/auth/auth-ui";
import { ResetPasswordForm } from "./form";

export default async function ResetPasswordPage() {
  const user = await recoveryUser(await createClient());

  if (!user) {
    return (
      <AuthCard
        title="This reset link has expired"
        description="Reset links work once, for one hour, and the new password has to be chosen within 15 minutes of opening one."
      >
        <TextLink href="/forgot-password">Request a new link</TextLink>
      </AuthCard>
    );
  }

  return <ResetPasswordForm email={user.email ?? ""} />;
}
