// Places an auth link may send the user after signing them in. Anything else,
// including other paths on this site, goes to the dashboard.
const ALLOWED_NEXT = new Set(["/dashboard"]);

export const DEFAULT_NEXT = "/dashboard";

export function safeNext(value: string | null | undefined): string {
  return value && ALLOWED_NEXT.has(value) ? value : DEFAULT_NEXT;
}
