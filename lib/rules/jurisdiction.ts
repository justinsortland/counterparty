// Conservative California jurisdiction gate. Exact-suffix match only — never
// a substring/`.includes()` check — so "California City, NV" or similar
// free text that merely contains "California" does not match. Unknown or
// ambiguous input always resolves to no match; there is no guessed fallback.
export function isCaliforniaJurisdiction(jurisdiction: string): boolean {
  const trimmed = jurisdiction.trim();
  if (trimmed.length === 0) return false;

  const lower = trimmed.toLowerCase();
  return lower.endsWith(", ca") || lower.endsWith(", california");
}
