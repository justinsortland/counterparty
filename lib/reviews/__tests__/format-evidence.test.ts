import { describe, it, expect } from "vitest";
import { formatEvidenceForDisplay, parseEvidenceItems } from "../format-evidence";
import type { EvidenceItem } from "@/lib/ai/reviewer";

describe("formatEvidenceForDisplay", () => {
  it("formats a SCOPE_FACT item as 'label: value'", () => {
    const evidence: EvidenceItem[] = [
      { id: "scope:projectType", type: "SCOPE_FACT", label: "Project type", value: "Remodel" },
    ];
    expect(formatEvidenceForDisplay(evidence)).toEqual([{ text: "Project type: Remodel" }]);
  });

  it("formats an ARTIFACT item as 'label: value' when a documentLabel is present", () => {
    const evidence: EvidenceItem[] = [
      { id: "artifact:abc123", type: "ARTIFACT", label: "site-plan.pdf", value: "Site plan" },
    ];
    expect(formatEvidenceForDisplay(evidence)).toEqual([{ text: "site-plan.pdf: Site plan" }]);
  });

  it("formats a DOCUMENT_REQUIREMENT item as 'label: value'", () => {
    const evidence: EvidenceItem[] = [
      {
        id: "doc:floor-plan",
        type: "DOCUMENT_REQUIREMENT",
        label: "Floor plan with dimensions",
        value: "not yet confirmed",
      },
    ];
    expect(formatEvidenceForDisplay(evidence)).toEqual([
      { text: "Floor plan with dimensions: not yet confirmed" },
    ]);
  });

  it("renders only the label when value is absent", () => {
    const evidence: EvidenceItem[] = [
      { id: "artifact:1", type: "ARTIFACT", label: "unlabeled-upload.pdf" },
    ];
    expect(formatEvidenceForDisplay(evidence)).toEqual([{ text: "unlabeled-upload.pdf" }]);
  });

  it("returns an empty array for empty evidence", () => {
    expect(formatEvidenceForDisplay([])).toEqual([]);
  });

  it("preserves input order", () => {
    const evidence: EvidenceItem[] = [
      { id: "scope:title", type: "SCOPE_FACT", label: "Project title", value: "New ADU" },
      { id: "scope:address", type: "SCOPE_FACT", label: "Project address", value: "123 Main St" },
    ];
    expect(formatEvidenceForDisplay(evidence).map((e) => e.text)).toEqual([
      "Project title: New ADU",
      "Project address: 123 Main St",
    ]);
  });

  it("dedupes identical formatted text for display without needing to touch the source array", () => {
    const evidence: EvidenceItem[] = [
      { id: "scope:a", type: "SCOPE_FACT", label: "Jurisdiction", value: "Example County" },
      { id: "scope:b", type: "SCOPE_FACT", label: "Jurisdiction", value: "Example County" },
    ];
    const result = formatEvidenceForDisplay(evidence);
    expect(result).toEqual([{ text: "Jurisdiction: Example County" }]);
    // Source array itself is untouched (still length 2) — dedup is display-only.
    expect(evidence).toHaveLength(2);
  });

  // ---------------------------------------------------------------------------
  // DOCUMENT_EXCERPT (Commit 3)
  // ---------------------------------------------------------------------------

  it("formats a DOCUMENT_EXCERPT item with `text` = source/page label and `excerpt` = the excerpt text, separately (not concatenated as 'label: value')", () => {
    const evidence: EvidenceItem[] = [
      {
        id: "excerpt:artifact-1:p3:c0",
        type: "DOCUMENT_EXCERPT",
        label: "Site plan · Page 3",
        value: "Rear yard setback shown as 12'-0\" from the property line to the proposed structure.",
      },
    ];
    expect(formatEvidenceForDisplay(evidence)).toEqual([
      {
        text: "Site plan · Page 3",
        excerpt: "Rear yard setback shown as 12'-0\" from the property line to the proposed structure.",
      },
    ]);
  });

  it("never renders the internal excerpt: evidence id anywhere in the formatted output", () => {
    const evidence: EvidenceItem[] = [
      {
        id: "excerpt:abc123:p1:c2",
        type: "DOCUMENT_EXCERPT",
        label: "Grading plan · Page 1",
        value: "Cut and fill volume totals 640 cubic yards.",
      },
    ];
    const [result] = formatEvidenceForDisplay(evidence);
    expect(result.text).not.toContain("excerpt:");
    expect(result.excerpt).not.toContain("excerpt:");
    expect(JSON.stringify(result)).not.toContain("abc123");
  });

  it("handles a DOCUMENT_EXCERPT item with a missing value safely — degrades to label-only, no crash", () => {
    const evidence: EvidenceItem[] = [
      { id: "excerpt:artifact-1:p1:c0", type: "DOCUMENT_EXCERPT", label: "Site plan · Page 1" },
    ];
    expect(formatEvidenceForDisplay(evidence)).toEqual([{ text: "Site plan · Page 1" }]);
  });

  it("dedupes identical DOCUMENT_EXCERPT entries the same way as the other three types", () => {
    const evidence: EvidenceItem[] = [
      { id: "excerpt:a:p1:c0", type: "DOCUMENT_EXCERPT", label: "Site plan · Page 1", value: "Same text." },
      { id: "excerpt:b:p1:c0", type: "DOCUMENT_EXCERPT", label: "Site plan · Page 1", value: "Same text." },
    ];
    expect(formatEvidenceForDisplay(evidence)).toEqual([{ text: "Site plan · Page 1", excerpt: "Same text." }]);
  });

  // ---------------------------------------------------------------------------
  // DOCUMENT_EXCERPT — DOCX (chunk-only locator) form (Commit 2, "Ground
  // reviews in DOCX excerpts"). formatEvidenceForDisplay() itself is
  // unchanged code (it only ever reads `type`/`label`/`value`, never
  // inspects the id's internal shape) — these are additive tests proving the
  // existing DOCUMENT_EXCERPT branch already renders a DOCX-shaped item
  // correctly with zero formatter changes required.
  // ---------------------------------------------------------------------------

  it("formats a DOCX-sourced DOCUMENT_EXCERPT item with the truthful 'Excerpt N' label, never a page reference", () => {
    const evidence: EvidenceItem[] = [
      {
        id: "excerpt:docxabc:c0",
        type: "DOCUMENT_EXCERPT",
        label: "Project narrative · Excerpt 1",
        value: "This project adds a rear addition.",
      },
    ];
    expect(formatEvidenceForDisplay(evidence)).toEqual([
      { text: "Project narrative · Excerpt 1", excerpt: "This project adds a rear addition." },
    ]);
  });

  it("never renders the internal excerpt: id or the placeholder page number for a DOCX-sourced item", () => {
    const evidence: EvidenceItem[] = [
      {
        id: "excerpt:docxabc:c0",
        type: "DOCUMENT_EXCERPT",
        label: "Project narrative · Excerpt 1",
        value: "This project adds a rear addition.",
      },
    ];
    const [result] = formatEvidenceForDisplay(evidence);
    expect(result.text).not.toContain("excerpt:");
    expect(result.text).not.toContain("Page 1");
    expect(JSON.stringify(result)).not.toContain("docxabc");
  });

  it("REGRESSION: the three original evidence types render identically to before DOCUMENT_EXCERPT support — no `excerpt` field present", () => {
    const evidence: EvidenceItem[] = [
      { id: "scope:title", type: "SCOPE_FACT", label: "Project title", value: "New ADU" },
      { id: "artifact:1", type: "ARTIFACT", label: "site-plan.pdf", value: "Site plan" },
      { id: "doc:floor-plan", type: "DOCUMENT_REQUIREMENT", label: "Floor plan", value: "not yet confirmed" },
      { id: "artifact:2", type: "ARTIFACT", label: "unlabeled-upload.pdf" },
    ];
    const result = formatEvidenceForDisplay(evidence);
    expect(result).toEqual([
      { text: "Project title: New ADU" },
      { text: "site-plan.pdf: Site plan" },
      { text: "Floor plan: not yet confirmed" },
      { text: "unlabeled-upload.pdf" },
    ]);
    for (const item of result) {
      expect(item).not.toHaveProperty("excerpt");
    }
  });
});

describe("parseEvidenceItems", () => {
  it("returns the array unchanged when every item is a well-formed EvidenceItem", () => {
    const raw = [
      { id: "scope:title", type: "SCOPE_FACT", label: "Project title", value: "New ADU" },
      { id: "artifact:1", type: "ARTIFACT", label: "plans.pdf" },
    ];
    expect(parseEvidenceItems(raw)).toEqual(raw);
  });

  it("returns an empty array for non-array input", () => {
    expect(parseEvidenceItems(null)).toEqual([]);
    expect(parseEvidenceItems(undefined)).toEqual([]);
    expect(parseEvidenceItems("not an array")).toEqual([]);
    expect(parseEvidenceItems({})).toEqual([]);
  });

  it("returns an empty array for an empty array (historical rows)", () => {
    expect(parseEvidenceItems([])).toEqual([]);
  });

  it("drops entries missing a required field (id, label, or a valid type) rather than inventing data", () => {
    const raw = [
      { id: "scope:title", type: "SCOPE_FACT", label: "Project title", value: "New ADU" },
      { type: "SCOPE_FACT", label: "Missing id" },
      { id: "scope:x", label: "Missing type" },
      { id: "scope:y", type: "NOT_A_REAL_TYPE", label: "Bad type" },
      { id: "scope:z", type: "SCOPE_FACT" },
    ];
    expect(parseEvidenceItems(raw)).toEqual([
      { id: "scope:title", type: "SCOPE_FACT", label: "Project title", value: "New ADU" },
    ]);
  });

  it("drops an entry whose value is present but not a string", () => {
    const raw = [{ id: "scope:x", type: "SCOPE_FACT", label: "X", value: 42 }];
    expect(parseEvidenceItems(raw)).toEqual([]);
  });

  it("recognizes DOCUMENT_EXCERPT as a valid evidence type (Commit 3)", () => {
    const raw = [
      {
        id: "excerpt:artifact-1:p3:c0",
        type: "DOCUMENT_EXCERPT",
        label: "Site plan · Page 3",
        value: "Rear yard setback shown as 12'-0\" from the property line.",
      },
    ];
    expect(parseEvidenceItems(raw)).toEqual(raw);
  });

  it("still drops malformed/unknown-type entries when DOCUMENT_EXCERPT items are mixed in (fails soft, no crash)", () => {
    const raw = [
      { id: "excerpt:a:p1:c0", type: "DOCUMENT_EXCERPT", label: "Site plan · Page 1", value: "Text." },
      { id: "excerpt:b:p1:c1", type: "NOT_A_REAL_TYPE", label: "Bad type", value: "Text." },
      { type: "DOCUMENT_EXCERPT", label: "Missing id" },
      "not even an object",
      null,
    ];
    expect(() => parseEvidenceItems(raw)).not.toThrow();
    expect(parseEvidenceItems(raw)).toEqual([
      { id: "excerpt:a:p1:c0", type: "DOCUMENT_EXCERPT", label: "Site plan · Page 1", value: "Text." },
    ]);
  });
});
