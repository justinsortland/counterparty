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
});
