// ---------------------------------------------------------------------------
// formatCodeReferenceLabel — pure display formatting for a ReviewIssue's
// model-generated `codeReference` (free-form text, e.g. "CBC Section
// 1030.2"). This value is NOT resolved against a jurisdiction code, not
// validated, not backed by web lookup or document extraction — it is an
// unverified model suggestion. Unlike the grounded `evidence` array (see
// format-evidence.ts), it has no traceable source Counterparty supplied or
// resolved, so the UI must never present it as a verified citation. Renders
// nothing (returns null) when `codeReference` is absent — historical and
// current rows without one continue to show no label, exactly as before.
// ---------------------------------------------------------------------------

export type FormattedCodeReference = { label: string; value: string };

export function formatCodeReferenceLabel(
  codeReference: string | null
): FormattedCodeReference | null {
  if (!codeReference) return null;
  return { label: "Suggested code reference", value: codeReference };
}
