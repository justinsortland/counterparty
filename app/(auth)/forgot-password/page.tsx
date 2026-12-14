import { LINK_MESSAGES } from "@/lib/auth/messages";
import { ForgotPasswordForm } from "./form";

export default async function ForgotPasswordPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return <ForgotPasswordForm linkError={error ? LINK_MESSAGES.link_invalid : undefined} />;
}
