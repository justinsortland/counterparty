export type ConfirmLink = { type: "email" | "recovery"; tokenHash: string };

const TOKEN_HASH = /^[A-Za-z0-9_-]{20,200}$/;

// "signup" is the older name Supabase used for a confirmation link
export function parseLink(type: unknown, tokenHash: unknown): ConfirmLink | null {
  if (typeof tokenHash !== "string" || !TOKEN_HASH.test(tokenHash)) return null;
  if (type === "email" || type === "signup") return { type: "email", tokenHash };
  if (type === "recovery") return { type: "recovery", tokenHash };
  return null;
}
