import { describe, expect, it } from "vitest";
import { computeCoverage } from "@/lib/ai/document-coverage";
import type { ArtifactForCoverage } from "@/lib/ai/document-coverage";
import { computeDelta } from "@/lib/ai/review-delta";
import { selectProfile } from "@/lib/ai/review-profiles";
import { parseEvidenceItems } from "@/lib/reviews/format-evidence";
import { parseRemediation } from "@/lib/reviews/format-remediation";
import { DEMO_SUBMISSIONS } from "../fixtures";
import { getFeaturedSubmission } from "../queries";

const reviews = DEMO_SUBMISSIONS.flatMap((submission) =>
  submission.reviews.map((review) => ({
    name: review.id,
    submission,
    review,
    files: review.snapshotArtifacts.map((s) => JSON.parse(s) as ArtifactForCoverage),
  }))
);
const requiredDocs = (s: (typeof DEMO_SUBMISSIONS)[number]) =>
  selectProfile(s.permitType, s.projectType).requiredDocuments;

describe("demo fixtures", () => {
  it("has five submissions covering every status, severity and verdict", () => {
    expect(DEMO_SUBMISSIONS).toHaveLength(5);
    expect(new Set(DEMO_SUBMISSIONS.map((s) => s.id)).size).toBe(5);
    expect(new Set(DEMO_SUBMISSIONS.map((s) => s.permitType)).size).toBeGreaterThanOrEqual(3);
    expect(new Set(DEMO_SUBMISSIONS.map((s) => s.status)).size).toBe(3);
    expect(new Set(reviews.map((r) => r.review.verdict)).size).toBe(3);
    expect(new Set(reviews.flatMap((r) => r.review.issues.map((i) => i.severity))).size).toBe(3);
  });

  it("uses only fictional locations, with no links, citations or model attribution", () => {
    for (const s of DEMO_SUBMISSIONS) {
      expect(s.address).toMatch(/, Cedar Hollow, CA$/);
      expect(s.jurisdiction).toContain("fictional");
      expect(s.attachments.every((a) => a.href === null)).toBe(true);
    }
    for (const { review } of reviews) {
      expect(review.modelVersion).toBeNull();
      expect(review.promptVersion).toBeNull();
      expect(review.rulePacks).toEqual([]);
      expect(review.issues.every((i) => i.codeReference === null)).toBe(true);
    }
    expect(JSON.stringify(DEMO_SUBMISSIONS)).not.toMatch(/§|https?:|storagePath|San Francisco|claude/i);
  });

  it.each(reviews)("$name never lists an attached document as missing", ({ submission, review, files }) => {
    const { covered, uncovered } = computeCoverage(requiredDocs(submission), files);
    for (const doc of review.missingDocs) {
      expect(covered).not.toContain(doc);
      expect(uncovered).toContain(doc);
    }
  });

  it.each(reviews)("$name follows the real verdict rules", ({ review }) => {
    const has = (severity: string) => review.issues.some((i) => i.severity === severity);
    expect(review.verdict).toBe(
      has("CRITICAL") ? "LIKELY_REJECT" : has("MAJOR") ? "CONDITIONAL" : "LIKELY_APPROVE"
    );
  });

  it.each(reviews)("$name records the profile that applies to its submission", ({ submission, review }) => {
    expect(review.reviewProfileId).toBe(selectProfile(submission.permitType, submission.projectType).id);
  });

  it.each(reviews)("$name has displayable evidence and next steps", ({ review }) => {
    for (const issue of review.issues) {
      expect(parseEvidenceItems(issue.evidence)).toHaveLength((issue.evidence as unknown[]).length);
      expect(parseEvidenceItems(issue.evidence).length).toBeGreaterThan(0);
      expect(parseRemediation(issue)).not.toBeNull();
      if (issue.remediationActionType === "UPLOAD_DOCUMENT") {
        expect(review.missingDocs).toContain(issue.remediationTarget);
      }
    }
  });

  it.each(DEMO_SUBMISSIONS.map((s) => ({ name: s.id, s })))("$name is internally consistent", ({ s }) => {
    const [latest] = s.reviews;
    expect(s.reviews.map((r) => r.revisionNumber)).toEqual(
      s.reviews.map((_, i) => s.reviews.length - i)
    );
    expect(s.status).toBe(
      !latest ? "DRAFT" : latest.issues.some((i) => i.severity === "CRITICAL") ? "NEEDS_REVISION" : "REVIEWED"
    );
    if (latest) {
      expect(latest.snapshotArtifacts.map((a) => JSON.parse(a).fileName)).toEqual(
        s.attachments.map((a) => a.fileName)
      );
      expect(latest.createdAt.getTime()).toBeLessThanOrEqual(s.updatedAt.getTime());
    }
    const dates = [s.createdAt, ...s.reviews.map((r) => r.createdAt).reverse()].map((d) => d.getTime());
    expect(dates).toEqual([...dates].sort((a, b) => a - b));
  });
});

describe("featured ADU", () => {
  const [rev2, rev1] = getFeaturedSubmission().reviews;

  it("goes from Likely Reject to Conditional", () => {
    expect([rev1.verdict, rev2.verdict]).toEqual(["LIKELY_REJECT", "CONDITIONAL"]);
  });

  it("compares with resolved, persisting and introduced issues", () => {
    const delta = computeDelta(rev2, rev1);
    expect(delta.resolved.map((i) => i.category)).toEqual(["Setbacks", "Energy Compliance"]);
    expect(delta.persisted.map((i) => i.category)).toEqual(["Utility Service", "Elevations"]);
    expect(delta.introduced.map((i) => i.category)).toEqual(["Site Plan Dimensions"]);
    expect(delta.docsAdded).toEqual([]);
  });

  it("backs every resolved document and the revised plan with a snapshot change", () => {
    const labels = (r: typeof rev1) => r.snapshotArtifacts.map((a) => JSON.parse(a).documentLabel);
    const names = (r: typeof rev1) => r.snapshotArtifacts.map((a) => JSON.parse(a).fileName);
    const { docsResolved } = computeDelta(rev2, rev1);
    expect(docsResolved).toHaveLength(1);
    expect(labels(rev1)).not.toContain(docsResolved[0]);
    expect(labels(rev2)).toContain(docsResolved[0]);
    expect(names(rev1)).toContain("Site Plan - Rev A.pdf");
    expect(names(rev2)).toContain("Site Plan - Rev B.pdf");
  });
});
