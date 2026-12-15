import { MIN_PASSWORD_LENGTH } from "./password-policy";

export type AuthErrorLike = { code?: string; status?: number; message?: string } | null | undefined;

const NETWORK = "We couldn't reach the server. Check your connection and try again.";
const TOO_MANY = "Too many attempts from this network. Wait a few minutes and try again.";
export const INVALID_EMAIL = "Enter a valid email address.";

// Shown whatever happened, so the page never tells anyone whether an account exists
export const CONFIRMATION_SENT =
  "If this address can be used for a new account, we've sent a confirmation link to it. If you already have an account, sign in or reset your password instead.";
export const RESEND_SENT =
  "If this address belongs to an account that still needs confirming, we've sent a new link. It can take a few minutes to arrive.";
export const RESET_SENT =
  "If an account uses this address, we've sent a link to reset its password. It can take a few minutes to arrive.";

export const LINK_MESSAGES: Record<string, string> = {
  confirmation_failed: "That confirmation link is invalid, expired, or already used. Request a new one below.",
  link_invalid: "That link is invalid, expired, or already used. Request a new one below.",
};

export const NOTICE_MESSAGES: Record<string, string> = {
  password_updated: "Your password was changed and you were signed out everywhere. Sign in with your new password.",
  password_updated_unconfirmed:
    "Your password was changed, but we couldn't confirm that your other devices were signed out. Sign in with your new password. To end every session, use Sign out after that.",
};

export const isNetworkError = (error: AuthErrorLike) => !!error && error.status === 0;

export function signInError(error: AuthErrorLike): { message: string; unconfirmed: boolean } {
  switch (error?.code) {
    case "invalid_credentials":
      return { message: "Incorrect email or password.", unconfirmed: false };
    case "email_not_confirmed":
      return { message: "Confirm your email address before signing in. We can send you a new link.", unconfirmed: true };
    case "over_request_rate_limit":
      return { message: TOO_MANY, unconfirmed: false };
  }
  if (isNetworkError(error)) return { message: NETWORK, unconfirmed: false };
  return { message: "We couldn't sign you in. Try again in a few minutes.", unconfirmed: false };
}

// An existing account and a repeated request look the same as a new sign-up.
export function signUpError(error: AuthErrorLike): string | null {
  if (!error) return null;
  switch (error.code) {
    case "user_already_exists":
    case "email_exists":
    case "over_email_send_rate_limit":
      return null;
    case "weak_password":
      return `Use a password with at least ${MIN_PASSWORD_LENGTH} characters.`;
    case "email_address_invalid":
    case "validation_failed":
      return INVALID_EMAIL;
    case "over_request_rate_limit":
      return TOO_MANY;
    case "signup_disabled":
      return "New accounts can't be created right now.";
  }
  if (isNetworkError(error)) return NETWORK;
  return "We couldn't create your account. Try again in a few minutes.";
}

export function passwordUpdateError(error: AuthErrorLike): string {
  switch (error?.code) {
    case "same_password":
      return "Choose a password you haven't used for this account.";
    case "weak_password":
      return `Use a password with at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  return "We couldn't change your password. Request a new reset link and try again.";
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const looksLikeEmail = (value: string) => EMAIL.test(value.trim());
