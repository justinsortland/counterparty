"use client";

import { startTransition, useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Notice, TextField } from "@/components/auth/auth-ui";
import { createClient } from "@/lib/supabase/client";
import { INVALID_EMAIL, looksLikeEmail, signInError } from "@/lib/auth/messages";
import { MIN_PASSWORD_LENGTH, PASSWORD_HINT, newPasswordError } from "@/lib/auth/password-policy";
import { MAX_NAME_LENGTH } from "@/lib/profile";
import { changeEmail, changePassword, renameWorkspace, updateDisplayName, type SettingsState } from "./actions";

type Action = (state: SettingsState, formData: FormData) => Promise<SettingsState>;

function Feedback({ state, clientError }: { state: SettingsState; clientError?: string | null }) {
  const error = clientError ?? state.error;
  if (error) return <Notice tone="error">{error}</Notice>;
  if (state.message) return <Notice tone="success">{state.message}</Notice>;
  return null;
}

function NameForm({ action, id, label, defaultValue, hint }: { action: Action; id: string; label: string; defaultValue: string; hint?: string }) {
  const [state, dispatch, pending] = useActionState(action, {});
  return (
    <form action={dispatch} className="space-y-3">
      <Feedback state={state} />
      <TextField id={id} name="name" label={label} defaultValue={defaultValue} maxLength={MAX_NAME_LENGTH} hint={hint} autoComplete={id === "display-name" ? "name" : "off"} />
      <Button type="submit" variant="outline" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}

export const DisplayNameForm = ({ name }: { name: string }) => (
  <NameForm action={updateDisplayName} id="display-name" label="Display name" defaultValue={name} hint="Shown in the sidebar. Leave empty to show only your email." />
);

export const WorkspaceNameForm = ({ name }: { name: string }) => (
  <NameForm action={renameWorkspace} id="workspace-name" label="Workspace name" defaultValue={name} />
);

// Signs in again in the browser with the current password. On success the
// session cookie now records a fresh password sign-in, which the server checks.
async function reauthenticate(email: string, password: string): Promise<string | null> {
  if (!password) return "Enter your current password.";
  const { error } = await createClient().auth.signInWithPassword({ email, password });
  if (!error) return null;
  return error.code === "invalid_credentials" ? "Your current password is incorrect." : signInError(error).message;
}

function useReauthenticatedAction(action: Action, email: string, check: (data: FormData) => string | null) {
  const [state, dispatch, pending] = useActionState(action, {});
  const [clientError, setClientError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const invalid = check(data);
    setClientError(invalid);
    if (invalid) return;

    setChecking(true);
    const failed = await reauthenticate(email, String(data.get("current") ?? ""));
    setChecking(false);
    setClientError(failed);
    if (failed) return;

    // The current password is only for the check above. The server never gets it.
    data.delete("current");
    form.reset();
    startTransition(() => dispatch(data));
  }

  return { state, clientError, busy: pending || checking, onSubmit };
}

export function ChangeEmailForm({ email }: { email: string }) {
  const { state, clientError, busy, onSubmit } = useReauthenticatedAction(changeEmail, email, (data) => {
    const next = String(data.get("email") ?? "").trim();
    if (!looksLikeEmail(next)) return INVALID_EMAIL;
    if (next.toLowerCase() === email.toLowerCase()) return "That's already your email address.";
    return null;
  });

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-3">
      <Feedback state={state} clientError={clientError} />
      <TextField id="new-email" name="email" label="New email" type="email" autoComplete="email" required />
      <TextField id="email-current-password" name="current" label="Current password" type="password" autoComplete="current-password" required />
      <Button type="submit" variant="outline" disabled={busy}>
        {busy ? "Sending…" : "Change email"}
      </Button>
    </form>
  );
}

export function ChangePasswordForm({ email }: { email: string }) {
  const { state, clientError, busy, onSubmit } = useReauthenticatedAction(changePassword, email, (data) => {
    const password = String(data.get("password") ?? "");
    return newPasswordError(password) ?? (password !== data.get("confirm") ? "The new passwords don't match." : null);
  });

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-3">
      <Feedback state={state} clientError={clientError} />
      {/* Lets password managers save the new password for the right account */}
      <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
      <TextField id="password-current" name="current" label="Current password" type="password" autoComplete="current-password" required />
      <TextField
        id="password-new"
        name="password"
        label="New password"
        type="password"
        autoComplete="new-password"
        minLength={MIN_PASSWORD_LENGTH}
        hint={PASSWORD_HINT}
        required
      />
      <TextField id="password-confirm" name="confirm" label="Confirm new password" type="password" autoComplete="new-password" required />
      <Button type="submit" variant="outline" disabled={busy}>
        {busy ? "Saving…" : "Change password"}
      </Button>
    </form>
  );
}
