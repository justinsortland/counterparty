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
  "JURISDICTION_RULE",
]);

// sourceUrl/sourceName are only ever populated on a JURISDICTION_RULE item
// (see EvidenceItem in lib/ai/reviewer.ts), but the type-guard below checks
// them generically (present-but-wrong-type -> drop the whole item) rather
// than gating on item.type — same "optional, not required" treatment as
// `value` already gets for every evidence type. This intentionally does NOT
// require sourceName/sourceUrl to be present on any item, including a
// JURISDICTION_RULE one: a historical/corrupt record with a missing or
// malformed source degrades to label-only display (see
// formatEvidenceForDisplay() below) rather than being dropped entirely.
export function parseEvidenceItems(raw: unknown): EvidenceItem[] {
  if (!Array.isArray(raw)) return [];

  return raw.filter((item): item is EvidenceItem => {
    if (!item || typeof item !== "object") return false;
    const r = item as Record<string, unknown>;
    return (
      typeof r.id === "string" &&
      typeof r.label === "string" &&
      VALID_EVIDENCE_TYPES.has(r.type as string) &&
      (r.value === undefined || typeof r.value === "string") &&
      (r.sourceUrl === undefined || typeof r.sourceUrl === "string") &&
      (r.sourceName === undefined || typeof r.sourceName === "string")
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
// JURISDICTION_RULE is rendered differently again, distinct from both the
// "label: value" treatment above and DOCUMENT_EXCERPT's label+excerpt
// treatment: `text` carries only the rule's title/section (the exact
// `${rule.title} — ${rule.sourceSection}` string buildJurisdictionRuleItems()
// in lib/ai/reviewer.ts already builds — server-controlled, never
// model-authored), and a separate `officialSource` field carries the
// server-controlled source metadata. `value` is DELIBERATELY never rendered
// here — for a JURISDICTION_RULE item it holds a multi-line dump of internal
// reviewer-facing fields (legalEffect/applicability/caveats/reviewerGuidance
// — see buildJurisdictionRuleItems()) meant to guide the model, not the
// user; showing it verbatim would leak implementation detail the ticket
// explicitly says must stay off the user-facing card.
//
// `officialSource` is present whenever the item is a JURISDICTION_RULE, even
// if both of its own fields end up empty (a malformed/historical record) —
// the presence of the field itself is what tells the UI "show the Official
// source badge"; its sourceUrl/sourceName sub-fields degrade independently:
//   - sourceUrl is populated ONLY when it passes isValidHttpsSourceUrl() below
//     (a non-empty, https:-parseable URL) — never rendered as a link
//     otherwise, and never derived from anything but the item's own
//     server-controlled sourceUrl field (never codeReference, never
//     model-authored text).
//   - sourceName is passed through whenever present as a non-empty string,
//     independent of sourceUrl's validity, so a valid name can still display
//     next to an invalid/missing link rather than being dropped together.
//
// Never renders raw internal IDs (scope:*/artifact:*/doc:*/excerpt:*/
// rule:*) or JSON. Applies visual-only dedup (identical formatted entries
// collapsed) — the persisted array itself is never touched.
// ---------------------------------------------------------------------------

export type FormattedEvidence = {
  text: string;
  excerpt?: string;
  officialSource?: { sourceName?: string; sourceUrl?: string };
};

// Read-side defense-in-depth only — the rule-pack write-time validator
// (lib/rules/validate-pack.ts's isAllowedSourceUrl()) already constrains
// sourceUrl to an allowed HTTPS official-domain URL when a pack is authored.
// This is a separate, deliberately simpler check (non-empty + https:
// protocol only, no domain allowlist) so the UI never blindly trusts
// whatever ended up in a persisted evidence snapshot — including a
// historical/corrupt row from before this validation existed — without
// coupling display logic to the rule-pack domain allowlist itself.
function isValidHttpsSourceUrl(url: string | undefined): url is string {
  if (!url) return false;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

export function formatEvidenceForDisplay(evidence: EvidenceItem[]): FormattedEvidence[] {
  const seen = new Set<string>();
  const out: FormattedEvidence[] = [];

  for (const item of evidence) {
    let formatted: FormattedEvidence;
    if (item.type === "JURISDICTION_RULE") {
      formatted = {
        text: item.label,
        officialSource: {
          sourceName: item.sourceName || undefined,
          sourceUrl: isValidHttpsSourceUrl(item.sourceUrl) ? item.sourceUrl : undefined,
        },
      };
    } else if (item.type === "DOCUMENT_EXCERPT") {
      formatted = item.value ? { text: item.label, excerpt: item.value } : { text: item.label };
    } else {
      formatted = { text: item.value ? `${item.label}: ${item.value}` : item.label };
    }

    const key = JSON.stringify(formatted);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(formatted);
  }

  return out;
}

// ---------------------------------------------------------------------------
// hasJurisdictionRuleEvidence — whether at least one issue in a review
// carries a persisted JURISDICTION_RULE evidence item, across the review's
// raw per-issue `evidence` Json columns. Used only to gate the minimal
// "sources are provided for review context" disclaimer sentence onto an
// existing footer location on the submission detail page and the printable
// report — never to change what evidence itself renders.
// ---------------------------------------------------------------------------

export function hasJurisdictionRuleEvidence(issues: { evidence: unknown }[]): boolean {
  return issues.some((issue) => parseEvidenceItems(issue.evidence).some((item) => item.type === "JURISDICTION_RULE"));
}
