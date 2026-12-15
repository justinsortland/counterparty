export const MIN_PASSWORD_LENGTH = 15;
// Supabase stores passwords with bcrypt, which reads at most 72 bytes
const MAX_PASSWORD_BYTES = 72;

export const PASSWORD_HINT = `At least ${MIN_PASSWORD_LENGTH} characters.`;

// Only for passwords being set. Signing in accepts any existing password.
export function newPasswordError(password: string): string | null {
  if ([...password].length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) return "Use 72 characters or fewer.";
  return null;
}
