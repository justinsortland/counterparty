"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { AuthCard, Notice, TextField, TextLink } from "@/components/auth/auth-ui";
import { INVALID_EMAIL, RESET_SENT, isNetworkError, looksLikeEmail } from "@/lib/auth/messages";

export function ForgotPasswordForm({ linkError }: { linkError?: string }) {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!looksLikeEmail(email)) {
      setError(INVALID_EMAIL);
      return;
    }
    setLoading(true);
    // The link in the email comes from Counterparty's recovery template. Any other
    // answer, including a rate limit that only existing accounts hit, gets the
    // same message, so this page can't reveal whether an account exists.
    const { error } = await createClient().auth.resetPasswordForEmail(email.trim());
    setLoading(false);
    if (isNetworkError(error)) {
      setError("We couldn't reach the server. Check your connection and try again.");
      return;
    }
    setSent(true);
  }

  if (sent) {
    return (
      <AuthCard title="Check your email" description={<p>{RESET_SENT}</p>}>
        <div className="space-y-1 text-sm text-zinc-600">
          <p>The link works once and expires in one hour.</p>
          <p>
            <TextLink href="/login">Back to sign in</TextLink>
          </p>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Reset your password" description="Enter your account's email address and we'll send you a link.">
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        {linkError && !error && <Notice tone="error">{linkError}</Notice>}
        {error && <Notice tone="error">{error}</Notice>}
        <TextField
          id="email"
          label="Email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Button type="submit" className="w-full" disabled={loading}>
          {loading ? "Sending…" : "Send reset link"}
        </Button>
      </form>
      <div className="mt-6 border-t border-zinc-100 pt-4 text-sm text-zinc-600">
        <TextLink href="/login">Back to sign in</TextLink>
      </div>
    </AuthCard>
  );
}
