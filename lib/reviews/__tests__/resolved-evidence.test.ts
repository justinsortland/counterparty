import { describe, expect, it } from "vitest";
import { findDocumentChanges } from "../resolved-evidence";

const LABEL = "Site plan showing setbacks";
const doc = (fileName: string, documentLabel: string | null = LABEL, sizeBytes = 100) =>
  JSON.stringify({ fileName, mimeType: "application/pdf", sizeBytes, documentLabel });
const excerpt = (label: string, value: string) => ({ id: `excerpt:${value}`, type: "DOCUMENT_EXCERPT", label, value });
const revision = (snapshotArtifacts: string[], evidence: unknown[] = []) => ({
  snapshotArtifacts,
  issues: [{ evidence }],
});
const citesSitePlan = { evidence: [excerpt(`${LABEL} · Page 1`, "3 ft")], remediationTarget: null };

describe("findDocumentChanges", () => {
  it("reports the replacement for a cited document, with text the later review quoted", () => {
    const later = revision([doc("plan-b.pdf")], [excerpt(`${LABEL} · Page 2`, "4 ft 6 in")]);
    expect(findDocumentChanges(citesSitePlan, revision([doc("plan-a.pdf")]), later)).toEqual([
      {
        fileName: "plan-b.pdf",
        change: "replaced",
        previousFileName: "plan-a.pdf",
        excerpts: [{ source: `${LABEL} · Page 2`, text: "4 ft 6 in" }],
      },
    ]);
  });

  it("reports a required document that was added", () => {
    const issue = { evidence: [], remediationTarget: LABEL };
    expect(findDocumentChanges(issue, revision([]), revision([doc("plan.pdf")]))).toEqual([
      { fileName: "plan.pdf", change: "added", excerpts: [] },
    ]);
  });

  it("reports a same-named file only when its size changed", () => {
    const before = revision([doc("plan.pdf", LABEL, 100)]);
    expect(findDocumentChanges(citesSitePlan, before, revision([doc("plan.pdf", LABEL, 200)]))[0].change).toBe("updated");
    expect(findDocumentChanges(citesSitePlan, before, before)).toEqual([]);
  });

  it("says nothing when the change is unrelated or the evidence is missing", () => {
    const later = revision([doc("plan-a.pdf"), doc("photos.pdf", "Photos")]);
    expect(findDocumentChanges(citesSitePlan, revision([doc("plan-a.pdf")]), later)).toEqual([]);
    expect(findDocumentChanges({ evidence: null, remediationTarget: null }, revision(["{bad"]), later)).toEqual([]);
  });

  it("does not attribute an excerpt when several files share the label", () => {
    const later = revision([doc("b.pdf"), doc("c.pdf")], [excerpt(`${LABEL} · Page 1`, "text")]);
    const changes = findDocumentChanges(citesSitePlan, revision([doc("a.pdf")]), later);
    expect(changes).toHaveLength(2);
    expect(changes.every((c) => c.excerpts.length === 0)).toBe(true);
  });
});
