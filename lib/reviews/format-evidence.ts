import type { EvidenceItem } from "@/lib/ai/reviewer";

// ---------------------------------------------------------------------------
// parseEvidenceItems — defensive read-side parsing of a ReviewIssue's stored
// `evidence` Json column back into EvidenceItem[]. Prisma types the raw
// column as Prisma.JsonValue (no compile-time shape guarantee), so this
// filters out anything that doesn't structurally match EvidenceItem rather
// than trusting the DB blindly. Malformed/unexpected entries are silently
// dropped, never invented or repaired — this is a safety net for
// historical/corrupt data, not a source of new evidence.
// ---------------------------------------------------------------------------

const VALID_EVIDENCE_TYPES = new Set(["SCOPE_FACT", "ARTIFACT", "DOCUMENT_REQUIREMENT"]);

export function parseEvidenceItems(raw: unknown): EvidenceItem[] {
  if (!Array.isArray(raw)) return [];

  return raw.filter((item): item is EvidenceItem => {
    if (!item || typeof item !== "object") return false;
    const r = item as Record<string, unknown>;
    return (
      typeof r.id === "string" &&
      typeof r.label === "string" &&
      VALID_EVIDENCE_TYPES.has(r.type as string) &&
      (r.value === undefined || typeof r.value === "string")
    );
  });
}

// ---------------------------------------------------------------------------
// formatEvidenceForDisplay — pure formatting for the UI's "Evidence"
// disclosure. Renders each EvidenceItem as "<label>: <value>" when a value is
// present, or just "<label>" when it isn't. Never renders raw internal IDs
// (scope:*/artifact:*/doc:*) or JSON. Applies visual-only dedup (identical
// formatted text collapsed) — the persisted array itself is never touched.
// ---------------------------------------------------------------------------

export type FormattedEvidence = { text: string };

export function formatEvidenceForDisplay(evidence: EvidenceItem[]): FormattedEvidence[] {
  const seen = new Set<string>();
  const out: FormattedEvidence[] = [];

  for (const item of evidence) {
    const text = item.value ? `${item.label}: ${item.value}` : item.label;
    if (seen.has(text)) continue;
    seen.add(text);
    out.push({ text });
  }

  return out;
}
