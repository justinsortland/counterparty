"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { AuthCard, Notice, TextField, TextLink } from "@/components/auth/auth-ui";
import { ResendConfirmation } from "@/components/auth/resend-confirmation";
import { CONFIRMATION_SENT, INVALID_EMAIL, looksLikeEmail, signUpError } from "@/lib/auth/messages";
import { MIN_PASSWORD_LENGTH, PASSWORD_HINT, newPasswordError } from "@/lib/auth/password-policy";

export default function SignupPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!email.trim()) {
      setError("Email is required.");
      return;
    }
    if (!looksLikeEmail(email)) {
      setError(INVALID_EMAIL);
      return;
    }
    if (!password) {
      setError("Password is required.");
      return;
    }
    const passwordError = newPasswordError(password);
    if (passwordError) {
      setError(passwordError);
      return;
    }

    setLoading(true);

    const supabase = createClient();
    const { error } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      // Used by Supabase's default email template. Counterparty's own template
      // links to /auth/confirm instead, which works in any browser.
      options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
    });

    const message = signUpError(error);
    if (message) {
      setError(message);
      setLoading(false);
      return;
    }

    setSuccess(true);
    setLoading(false);
  }

  if (success) {
    return (
      <AuthCard
        title="Check your email"
        description={
          <>
            <p>{CONFIRMATION_SENT}</p>
            <p className="mt-2">
              Address: <span className="font-medium text-zinc-700 break-all">{email.trim()}</span>
            </p>
          </>
        }
      >
        <ResendConfirmation email={email.trim()} />
        <div className="mt-6 flex flex-col gap-1 border-t border-zinc-100 pt-4 text-sm text-zinc-600">
          <TextLink href="/login">Sign in</TextLink>
          <TextLink href="/forgot-password">Reset your password</TextLink>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Create an account"
      description={
        <>
          Already have an account? <TextLink href="/login">Sign in</TextLink>
        </>
      }
    >
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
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

        <TextField
          id="password"
          label="Password"
          type="password"
          required
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          hint={PASSWORD_HINT}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />

        <Button type="submit" className="w-full" disabled={loading}>
          {loading ? "Creating account…" : "Create account"}
        </Button>
      </form>
    </AuthCard>
  );
}
