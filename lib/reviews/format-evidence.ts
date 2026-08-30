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

const VALID_EVIDENCE_TYPES = new Set([
  "SCOPE_FACT",
  "ARTIFACT",
  "DOCUMENT_REQUIREMENT",
  "DOCUMENT_EXCERPT",
]);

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
// disclosure. Renders each of the three original evidence types (SCOPE_FACT,
// ARTIFACT, DOCUMENT_REQUIREMENT) as "<label>: <value>" when a value is
// present, or just "<label>" when it isn't — UNCHANGED from before
// DOCUMENT_EXCERPT support.
//
// DOCUMENT_EXCERPT is rendered differently: `text` carries only the source
// label (e.g. "Site plan · Page 3" — the exact string buildDocumentExcerptItems()
// in lib/ai/reviewer.ts already builds), and the excerpt's actual text goes
// on a separate `excerpt` field so the UI can render it in a visually
// distinct quote-style treatment rather than concatenated inline like
// "label: value". A DOCUMENT_EXCERPT item with a missing/empty `value`
// (should not occur in practice — buildDocumentExcerptItems() always sets
// one — but parseEvidenceItems() only requires `value` to be a string when
// present, not present at all) safely degrades to a label-only entry, same
// as the other three types' missing-value case.
//
// Never renders raw internal IDs (scope:*/artifact:*/doc:*/excerpt:*) or
// JSON. Applies visual-only dedup (identical formatted entries collapsed) —
// the persisted array itself is never touched.
// ---------------------------------------------------------------------------

export type FormattedEvidence = { text: string; excerpt?: string };

export function formatEvidenceForDisplay(evidence: EvidenceItem[]): FormattedEvidence[] {
  const seen = new Set<string>();
  const out: FormattedEvidence[] = [];

  for (const item of evidence) {
    const formatted: FormattedEvidence =
      item.type === "DOCUMENT_EXCERPT"
        ? item.value
          ? { text: item.label, excerpt: item.value }
          : { text: item.label }
        : { text: item.value ? `${item.label}: ${item.value}` : item.label };

    const key = JSON.stringify(formatted);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(formatted);
  }

  return out;
}
