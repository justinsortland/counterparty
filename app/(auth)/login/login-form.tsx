"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { AuthCard, Notice, TextField, TextLink } from "@/components/auth/auth-ui";
import { ResendConfirmation } from "@/components/auth/resend-confirmation";
import { signInError } from "@/lib/auth/messages";

export function LoginForm({ linkError, notice }: { linkError?: string; notice?: string }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [unconfirmedEmail, setUnconfirmedEmail] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setUnconfirmedEmail(null);

    if (!email.trim()) {
      setError("Email is required.");
      return;
    }
    if (!password) {
      setError("Password is required.");
      return;
    }

    setLoading(true);

    const supabase = createClient();
    const { error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });

    if (error) {
      const { message, unconfirmed } = signInError(error);
      setError(message);
      if (unconfirmed) setUnconfirmedEmail(email.trim());
      setLoading(false);
      return;
    }

    router.push("/dashboard");
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <AuthCard
        title="Sign in"
        description={
          <>
            Don&apos;t have an account? <TextLink href="/signup">Sign up</TextLink>
          </>
        }
      >
        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          {notice && <Notice tone="success">{notice}</Notice>}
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

          <TextField
            id="password"
            label="Password"
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />

          <Button type="submit" className="w-full" disabled={loading}>
            {loading ? "Signing in…" : "Sign in"}
          </Button>
        </form>

        {unconfirmedEmail && (
          <div className="mt-4">
            <ResendConfirmation key={unconfirmedEmail} email={unconfirmedEmail} />
          </div>
        )}

        <div className="mt-6 flex flex-col gap-1 border-t border-zinc-100 pt-4 text-sm text-zinc-600">
          <TextLink href="/forgot-password">Forgot your password?</TextLink>
          <TextLink href="/resend-confirmation">Didn&apos;t get a confirmation email?</TextLink>
        </div>
      </AuthCard>
    </div>
  );
}
