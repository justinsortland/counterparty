"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Notice, TextField } from "@/components/auth/auth-ui";
import { INVALID_EMAIL, RESEND_SENT, isNetworkError, looksLikeEmail } from "@/lib/auth/messages";

const COOLDOWN_SECONDS = 60;

// With an email, only the button is shown. Every answer from Supabase gets the
// same message, so it can't be used to find out whether an account exists.
export function ResendConfirmation({ email: knownEmail }: { email?: string }) {
  const [email, setEmail] = useState(knownEmail ?? "");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!looksLikeEmail(email)) {
      setError(INVALID_EMAIL);
      return;
    }
    setSending(true);
    const { error } = await createClient().auth.resend({
      type: "signup",
      email: email.trim(),
      // Used by Supabase's default email template, which opens the link in this browser
      options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
    });
    setSending(false);
    if (isNetworkError(error)) {
      setError("We couldn't reach the server. Check your connection and try again.");
      return;
    }
    setSent(true);
    setWait(COOLDOWN_SECONDS);
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4">
      {error && <Notice tone="error">{error}</Notice>}
      {sent && <Notice tone="success">{RESEND_SENT}</Notice>}
      {!knownEmail && (
        <TextField
          id="resend-email"
          label="Email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      )}
      <Button type="submit" variant="outline" className="w-full" disabled={sending || wait > 0}>
        {sending ? "Sending…" : wait > 0 ? `Send again in ${wait}s` : "Resend confirmation email"}
      </Button>
    </form>
  );
}
