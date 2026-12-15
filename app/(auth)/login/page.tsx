import { LINK_MESSAGES, NOTICE_MESSAGES } from "@/lib/auth/messages";
import { LoginForm } from "./login-form";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; notice?: string }>;
}) {
  const { error, notice } = await searchParams;
  return (
    <LoginForm
      linkError={error ? (LINK_MESSAGES[error] ?? LINK_MESSAGES.link_invalid) : undefined}
      notice={notice ? NOTICE_MESSAGES[notice] : undefined}
    />
  );
}
