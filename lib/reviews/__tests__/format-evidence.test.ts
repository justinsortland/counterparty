import { describe, it, expect } from "vitest";
import { formatEvidenceForDisplay, parseEvidenceItems, hasJurisdictionRuleEvidence } from "../format-evidence";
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

  // ---------------------------------------------------------------------------
  // JURISDICTION_RULE (Commit 3, "Render jurisdiction rule evidence")
  // ---------------------------------------------------------------------------

  it("formats a JURISDICTION_RULE item with a valid HTTPS sourceUrl as `text` = label, `officialSource` = { sourceName, sourceUrl }", () => {
    const evidence: EvidenceItem[] = [
      {
        id: "rule:california:building-adu:setback",
        type: "JURISDICTION_RULE",
        label: "ADU Setback — State Maximum — Gov. Code §§ 66314(d)(7), 66321(b)(3)",
        value: "Legal effect: AGENCY_LIMIT\nRule: ...\nApplicability: ...\nCaveats: ...\nReviewer guidance: ...",
        sourceName: "California Government Code",
        sourceUrl: "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66314.",
      },
    ];
    expect(formatEvidenceForDisplay(evidence)).toEqual([
      {
        text: "ADU Setback — State Maximum — Gov. Code §§ 66314(d)(7), 66321(b)(3)",
        officialSource: {
          sourceName: "California Government Code",
          sourceUrl: "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66314.",
        },
      },
    ]);
  });

  it("never renders the internal `value` field for a JURISDICTION_RULE item — no legalEffect/applicability/caveats/reviewerGuidance leakage", () => {
    const evidence: EvidenceItem[] = [
      {
        id: "rule:california:building-adu:height",
        type: "JURISDICTION_RULE",
        label: "ADU Height — State Minimum — Gov. Code § 66321(b)(4)(A)–(D)",
        value: "Legal effect: APPLICANT_ENTITLEMENT\nRule: some statement\nApplicability: some applicability\nCaveats: some caveat\nReviewer guidance: some guidance",
        sourceName: "California Government Code",
        sourceUrl: "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66321.",
      },
    ];
    const [result] = formatEvidenceForDisplay(evidence);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("APPLICANT_ENTITLEMENT");
    expect(serialized).not.toContain("Reviewer guidance");
    expect(serialized).not.toContain("Applicability");
    expect(serialized).not.toContain("Caveats");
  });

  it("never renders the internal rule: evidence id anywhere in the formatted output", () => {
    const evidence: EvidenceItem[] = [
      {
        id: "rule:california:building-adu:setback",
        type: "JURISDICTION_RULE",
        label: "ADU Setback — State Maximum",
        sourceName: "California Government Code",
        sourceUrl: "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66314.",
      },
    ];
    const [result] = formatEvidenceForDisplay(evidence);
    expect(JSON.stringify(result)).not.toContain("rule:california");
  });

  it("degrades safely to officialSource with no sourceUrl when sourceUrl is a non-HTTPS scheme — no invented link, no crash", () => {
    const evidence: EvidenceItem[] = [
      {
        id: "rule:california:building-adu:setback",
        type: "JURISDICTION_RULE",
        label: "ADU Setback — State Maximum",
        sourceName: "California Government Code",
        sourceUrl: "http://leginfo.legislature.ca.gov/insecure",
      },
    ];
    expect(formatEvidenceForDisplay(evidence)).toEqual([
      {
        text: "ADU Setback — State Maximum",
        officialSource: { sourceName: "California Government Code", sourceUrl: undefined },
      },
    ]);
  });

  it("degrades safely to officialSource with no sourceUrl when sourceUrl is not a parseable URL at all — no invented link, no crash", () => {
    const evidence: EvidenceItem[] = [
      {
        id: "rule:california:building-adu:setback",
        type: "JURISDICTION_RULE",
        label: "ADU Setback — State Maximum",
        sourceName: "California Government Code",
        sourceUrl: "not a url",
      },
    ];
    expect(() => formatEvidenceForDisplay(evidence)).not.toThrow();
    expect(formatEvidenceForDisplay(evidence)[0].officialSource?.sourceUrl).toBeUndefined();
  });

  it("degrades safely to an officialSource badge with no sourceName/sourceUrl at all for a malformed/historical JURISDICTION_RULE record — no crash", () => {
    const evidence: EvidenceItem[] = [
      { id: "rule:california:building-adu:setback", type: "JURISDICTION_RULE", label: "ADU Setback — State Maximum" },
    ];
    expect(formatEvidenceForDisplay(evidence)).toEqual([
      { text: "ADU Setback — State Maximum", officialSource: { sourceName: undefined, sourceUrl: undefined } },
    ]);
  });

  it("renders a mixed-evidence issue (one DOCUMENT_EXCERPT + one JURISDICTION_RULE) correctly and in order", () => {
    const evidence: EvidenceItem[] = [
      {
        id: "excerpt:artifact-1:p1:c0",
        type: "DOCUMENT_EXCERPT",
        label: "Site plan · Page 1",
        value: "Rear yard setback shown as 6'-0\" from the property line.",
      },
      {
        id: "rule:california:building-adu:setback",
        type: "JURISDICTION_RULE",
        label: "ADU Setback — State Maximum",
        sourceName: "California Government Code",
        sourceUrl: "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66314.",
      },
    ];
    expect(formatEvidenceForDisplay(evidence)).toEqual([
      { text: "Site plan · Page 1", excerpt: "Rear yard setback shown as 6'-0\" from the property line." },
      {
        text: "ADU Setback — State Maximum",
        officialSource: {
          sourceName: "California Government Code",
          sourceUrl: "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66314.",
        },
      },
    ]);
  });

  it("dedupes identical JURISDICTION_RULE entries the same way as the other evidence types", () => {
    const evidence: EvidenceItem[] = [
      {
        id: "rule:california:building-adu:setback",
        type: "JURISDICTION_RULE",
        label: "ADU Setback — State Maximum",
        sourceName: "California Government Code",
        sourceUrl: "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66314.",
      },
      {
        // Different id, identical rendered content.
        id: "rule:california:building-adu:setback-duplicate",
        type: "JURISDICTION_RULE",
        label: "ADU Setback — State Maximum",
        sourceName: "California Government Code",
        sourceUrl: "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66314.",
      },
    ];
    expect(formatEvidenceForDisplay(evidence)).toHaveLength(1);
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

  // ---------------------------------------------------------------------------
  // JURISDICTION_RULE (Commit 3, "Render jurisdiction rule evidence") — this
  // is the direct regression test closing the gap Commit 2 flagged: a
  // persisted JURISDICTION_RULE evidence item must survive parsing rather
  // than being silently filtered out.
  // ---------------------------------------------------------------------------

  it("recognizes JURISDICTION_RULE as a valid evidence type, preserving sourceUrl/sourceName", () => {
    const raw = [
      {
        id: "rule:california:building-adu:setback",
        type: "JURISDICTION_RULE",
        label: "ADU Setback — State Maximum — Gov. Code §§ 66314(d)(7), 66321(b)(3)",
        value: "Legal effect: AGENCY_LIMIT\nRule: ...",
        sourceName: "California Government Code",
        sourceUrl: "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66314.",
      },
    ];
    expect(parseEvidenceItems(raw)).toEqual(raw);
  });

  it("parses a JURISDICTION_RULE item with no sourceUrl/sourceName at all — those fields are optional, not required", () => {
    const raw = [
      { id: "rule:california:building-adu:setback", type: "JURISDICTION_RULE", label: "ADU Setback — State Maximum" },
    ];
    expect(parseEvidenceItems(raw)).toEqual(raw);
  });

  it("drops a JURISDICTION_RULE item whose sourceUrl or sourceName is present but not a string, rather than inventing/coercing a value", () => {
    const raw = [
      { id: "rule:x", type: "JURISDICTION_RULE", label: "Bad sourceUrl", sourceUrl: 12345 },
      { id: "rule:y", type: "JURISDICTION_RULE", label: "Bad sourceName", sourceName: { nested: true } },
      { id: "rule:z", type: "JURISDICTION_RULE", label: "Good rule", sourceUrl: "https://example.gov/x" },
    ];
    expect(parseEvidenceItems(raw)).toEqual([
      { id: "rule:z", type: "JURISDICTION_RULE", label: "Good rule", sourceUrl: "https://example.gov/x" },
    ]);
  });

  it("still drops malformed/unknown-type entries when JURISDICTION_RULE items are mixed in with the other evidence types (fails soft, no crash)", () => {
    const raw = [
      { id: "scope:title", type: "SCOPE_FACT", label: "Project title", value: "New ADU" },
      {
        id: "rule:california:building-adu:setback",
        type: "JURISDICTION_RULE",
        label: "ADU Setback — State Maximum",
        sourceUrl: "https://leginfo.legislature.ca.gov/x",
      },
      { id: "rule:bad", type: "NOT_A_REAL_TYPE", label: "Bad type" },
      null,
    ];
    expect(() => parseEvidenceItems(raw)).not.toThrow();
    expect(parseEvidenceItems(raw)).toEqual([
      { id: "scope:title", type: "SCOPE_FACT", label: "Project title", value: "New ADU" },
      {
        id: "rule:california:building-adu:setback",
        type: "JURISDICTION_RULE",
        label: "ADU Setback — State Maximum",
        sourceUrl: "https://leginfo.legislature.ca.gov/x",
      },
    ]);
  });
});

describe("hasJurisdictionRuleEvidence", () => {
  it("returns true when at least one issue carries a JURISDICTION_RULE evidence item", () => {
    const issues = [
      { evidence: [{ id: "scope:x", type: "SCOPE_FACT", label: "X", value: "Y" }] },
      {
        evidence: [
          { id: "rule:california:building-adu:setback", type: "JURISDICTION_RULE", label: "ADU Setback" },
        ],
      },
    ];
    expect(hasJurisdictionRuleEvidence(issues)).toBe(true);
  });

  it("returns false when no issue carries a JURISDICTION_RULE evidence item", () => {
    const issues = [
      { evidence: [{ id: "scope:x", type: "SCOPE_FACT", label: "X", value: "Y" }] },
      { evidence: [] },
    ];
    expect(hasJurisdictionRuleEvidence(issues)).toBe(false);
  });

  it("returns false for an empty issues array", () => {
    expect(hasJurisdictionRuleEvidence([])).toBe(false);
  });

  it("returns false safely for malformed/non-array evidence rather than crashing", () => {
    const issues = [{ evidence: null }, { evidence: "not an array" }];
    expect(() => hasJurisdictionRuleEvidence(issues)).not.toThrow();
    expect(hasJurisdictionRuleEvidence(issues)).toBe(false);
  });
});
