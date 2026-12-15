"use client";

import { startTransition, useActionState, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { Notice, PasswordField, TextField } from "@/components/auth/auth-ui";
import { createClient } from "@/lib/supabase/client";
import { INVALID_EMAIL, looksLikeEmail, signInError } from "@/lib/auth/messages";
import { MIN_PASSWORD_LENGTH, PASSWORD_HINT, newPasswordError } from "@/lib/auth/password-policy";
import { MAX_NAME_LENGTH } from "@/lib/profile";
import { changeEmail, changePassword, deleteAccount, renameWorkspace, updateDisplayName, type SettingsState } from "./actions";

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
      <Button type="submit" disabled={pending}>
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
  const [open, setOpen] = useState(false);
  const [stale, setStale] = useState(false);
  const [state, dispatch, pending] = useActionState(async (prev: SettingsState, data: FormData) => {
    const next = await action(prev, data);
    if (next.message) setOpen(false);
    return next;
  }, {});
  const [clientError, setClientError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const invalid = check(data);
    setStale(false);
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

  function show() {
    setStale(true);
    setClientError(null);
    setOpen(true);
  }

  // Closing unmounts the form, which clears every field
  function cancel() {
    flushSync(() => {
      setClientError(null);
      setStale(true);
      setOpen(false);
    });
    toggle.current?.focus();
  }

  return { open, show, cancel, toggle, state: stale ? {} : state, clientError, busy: pending || checking, onSubmit };
}

function Collapsed({ label, show, toggle, children }: { label: string; show: () => void; toggle: React.Ref<HTMLButtonElement>; children: React.ReactNode }) {
  return (
    <div className="space-y-3">
      {children}
      <Button ref={toggle} type="button" variant="outline" onClick={show}>
        {label}
      </Button>
    </div>
  );
}

function Actions({
  busy,
  idle,
  working,
  cancel,
  destructive = false,
  disabled = false,
}: {
  busy: boolean;
  idle: string;
  working: string;
  cancel: () => void;
  destructive?: boolean;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button type="submit" variant={destructive ? "destructive" : "default"} disabled={busy || disabled}>
        {busy ? working : idle}
      </Button>
      <Button type="button" variant="outline" onClick={cancel} disabled={busy}>
        Cancel
      </Button>
    </div>
  );
}

export function ChangeEmailForm({ email }: { email: string }) {
  const { open, show, cancel, toggle, state, clientError, busy, onSubmit } = useReauthenticatedAction(changeEmail, email, (data) => {
    const next = String(data.get("email") ?? "").trim();
    if (!looksLikeEmail(next)) return INVALID_EMAIL;
    if (next.toLowerCase() === email.toLowerCase()) return "That's already your email address.";
    return null;
  });

  if (!open) {
    return (
      <Collapsed label="Change email" show={show} toggle={toggle}>
        <Feedback state={state} />
      </Collapsed>
    );
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-3" aria-label="Change email">
      <Feedback state={state} clientError={clientError} />
      {/* Tells password managers which account the current password belongs to,
          so they don't fill the new email field with the saved address */}
      <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
      <TextField id="new-email" name="email" label="New email" type="email" autoComplete="off" autoFocus required />
      <PasswordField id="email-current-password" name="current" label="Current password" autoComplete="current-password" required />
      <Actions busy={busy} idle="Send confirmation links" working="Sending…" cancel={cancel} />
    </form>
  );
}

export function ChangePasswordForm({ email }: { email: string }) {
  const { open, show, cancel, toggle, state, clientError, busy, onSubmit } = useReauthenticatedAction(changePassword, email, (data) => {
    const password = String(data.get("password") ?? "");
    return newPasswordError(password) ?? (password !== data.get("confirm") ? "The new passwords don't match." : null);
  });

  if (!open) {
    return (
      <Collapsed label="Change password" show={show} toggle={toggle}>
        <Feedback state={state} />
      </Collapsed>
    );
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-3" aria-label="Change password">
      <Feedback state={state} clientError={clientError} />
      {/* Lets password managers save the new password for the right account */}
      <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
      <PasswordField id="password-current" name="current" label="Current password" autoComplete="current-password" autoFocus required />
      <PasswordField
        id="password-new"
        name="password"
        label="New password"
        autoComplete="new-password"
        minLength={MIN_PASSWORD_LENGTH}
        hint={PASSWORD_HINT}
        required
      />
      <PasswordField id="password-confirm" name="confirm" label="Confirm new password" autoComplete="new-password" required />
      <Actions busy={busy} idle="Update password" working="Saving…" cancel={cancel} />
    </form>
  );
}

export function DeleteAccountForm({ email }: { email: string }) {
  const [typed, setTyped] = useState("");
  const matches = typed.trim().toLowerCase() === email.toLowerCase();
  const { open, show, cancel, toggle, state, clientError, busy, onSubmit } = useReauthenticatedAction(deleteAccount, email, (data) =>
    String(data.get("confirmEmail") ?? "").trim().toLowerCase() === email.toLowerCase()
      ? null
      : "Type your email address exactly as shown to confirm."
  );

  if (!open) {
    return (
      <Collapsed label="Delete account" show={show} toggle={toggle}>
        <Feedback state={state} />
      </Collapsed>
    );
  }

  return (
    <form
      onSubmit={onSubmit}
      noValidate
      className="space-y-3"
      aria-label="Delete account"
      onReset={() => setTyped("")}
    >
      <Feedback state={state} clientError={clientError} />
      <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
      <PasswordField id="delete-current-password" name="current" label="Current password" autoComplete="current-password" autoFocus required />
      <TextField
        id="delete-confirm-email"
        name="confirmEmail"
        label="Type your email address to confirm"
        hint={email}
        type="text"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        required
      />
      <Actions
        busy={busy}
        idle="Delete my account permanently"
        working="Deleting…"
        cancel={() => {
          setTyped("");
          cancel();
        }}
        destructive
        disabled={!matches}
      />
    </form>
  );
}
