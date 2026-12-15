export const MAX_NAME_LENGTH = 80;

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

export type NameResult = { value: string | null } | { error: string };

export function cleanName(raw: unknown, { label, required }: { label: string; required: boolean }): NameResult {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return required ? { error: `${label} can't be empty.` } : { value: null };
  if ([...value].length > MAX_NAME_LENGTH) return { error: `${label} can be at most ${MAX_NAME_LENGTH} characters.` };
  if (CONTROL.test(value)) return { error: `${label} can't contain line breaks or control characters.` };
  return { value };
}
