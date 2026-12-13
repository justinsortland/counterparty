import { parseEvidenceItems } from "./format-evidence";

type Artifact = { fileName: string; sizeBytes: number; documentLabel?: string | null };

type RevisionDocuments = { snapshotArtifacts: string[]; issues: { evidence: unknown }[] };

export type DocumentChange = {
  fileName: string;
  change: "added" | "replaced" | "updated";
  // Set only for "replaced"
  previousFileName?: string;
  // Text the later review itself quoted from this document
  excerpts: { source: string; text: string }[];
};

function parseArtifacts(snapshot: string[]): Artifact[] {
  return snapshot.flatMap((raw) => {
    try {
      const a = JSON.parse(raw);
      return a && typeof a.fileName === "string" ? [a as Artifact] : [];
    } catch {
      return [];
    }
  });
}

// "Site plan · Page 2" → "Site plan" (see buildDocumentExcerptItems in lib/ai/reviewer.ts)
const excerptSource = (label: string) => label.replace(/ · (Page|Excerpt) \d+$/, "");

const isNamed = (artifact: Artifact, name: string) =>
  [artifact.documentLabel, artifact.fileName, artifact.fileName.replace(/\.[^.]+$/, "")].includes(name);

/**
 * Finds the documents a resolved issue depended on that differ in the later
 * revision. This reports recorded document changes only. It never claims that a
 * change is why the issue is gone, and returns [] when nothing relevant changed.
 */
export function findDocumentChanges(
  issue: { evidence: unknown; remediationTarget: string | null },
  earlier: RevisionDocuments,
  later: RevisionDocuments
): DocumentChange[] {
  const before = parseArtifacts(earlier.snapshotArtifacts);
  const after = parseArtifacts(later.snapshotArtifacts);
  const evidence = parseEvidenceItems(issue.evidence);

  const labels = new Set<string>();
  if (issue.remediationTarget) labels.add(issue.remediationTarget);
  for (const item of evidence) {
    if (item.type === "DOCUMENT_REQUIREMENT") labels.add(item.label);
    if (item.type === "DOCUMENT_EXCERPT" || item.type === "ARTIFACT") {
      const cited = before.find((a) => isNamed(a, excerptSource(item.label)));
      if (cited?.documentLabel) labels.add(cited.documentLabel);
    }
  }

  const laterExcerpts = later.issues
    .flatMap((i) => parseEvidenceItems(i.evidence))
    .filter((item) => item.type === "DOCUMENT_EXCERPT" && item.value);

  return [...labels].flatMap((label) => {
    const old = before.filter((a) => a.documentLabel === label);
    const current = after.filter((a) => a.documentLabel === label);
    return current.flatMap((a): DocumentChange[] => {
      const sameName = old.find((o) => o.fileName === a.fileName);
      if (sameName && sameName.sizeBytes === a.sizeBytes) return [];

      // With several files under one label, an excerpt can't be tied to one of them
      const excerpts =
        current.length > 1
          ? []
          : laterExcerpts
              .filter((item) => isNamed(a, excerptSource(item.label)))
              .map((item) => ({ source: item.label, text: item.value! }))
              .filter((e, i, all) => all.findIndex((x) => x.text === e.text) === i);

      if (sameName) return [{ fileName: a.fileName, change: "updated", excerpts }];
      if (old.length === 1 && !after.some((x) => x.fileName === old[0].fileName)) {
        return [{ fileName: a.fileName, change: "replaced", previousFileName: old[0].fileName, excerpts }];
      }
      return [{ fileName: a.fileName, change: "added", excerpts }];
    });
  });
}
