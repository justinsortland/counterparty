"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { AuthCard, Notice, TextField, TextLink } from "@/components/auth/auth-ui";
import { MIN_PASSWORD_LENGTH, PASSWORD_HINT, newPasswordError } from "@/lib/auth/password-policy";
import { resetPassword, type ResetState } from "./actions";

export function ResetPasswordForm({ email }: { email: string }) {
  const [state, action, pending] = useActionState<ResetState, FormData>(resetPassword, { error: null });
  const [clientError, setClientError] = useState<string | null>(null);

  function check(e: React.FormEvent<HTMLFormElement>) {
    const data = new FormData(e.currentTarget);
    const password = String(data.get("password"));
    const error = newPasswordError(password) ?? (password !== data.get("confirm") ? "The passwords don't match." : null);
    setClientError(error);
    if (error) e.preventDefault();
  }

  const error = clientError ?? state.error;

  return (
    <AuthCard title="Choose a new password" description="You'll be signed out on every device and asked to sign in again.">
      <form action={action} onSubmit={check} noValidate className="space-y-4">
        {error && (
          <Notice tone="error">
            {error}
            {state.expired && !clientError && (
              <>
                {" "}
                <TextLink href="/forgot-password">Request a new link</TextLink>
              </>
            )}
          </Notice>
        )}
        {/* Lets password managers save the new password for the right account */}
        <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
        <TextField
          id="password"
          name="password"
          label="New password"
          type="password"
          required
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          hint={PASSWORD_HINT}
        />
        <TextField id="confirm" name="confirm" label="Confirm new password" type="password" required autoComplete="new-password" />
        <Button type="submit" className="w-full" disabled={pending}>
          {pending ? "Saving…" : "Change password"}
        </Button>
      </form>
    </AuthCard>
  );
}
