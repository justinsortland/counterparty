import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IssueSeverity, SubmissionStatus } from "@prisma/client";

const { mockFindMany } = vi.hoisted(() => ({ mockFindMany: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { submission: { findMany: mockFindMany } } }));

const { countOpenCriticalIssues } = await import("../open-critical-issues");
const { getOpenCriticalIssueCount } = await import("../get-open-critical-issue-count");

const rev = (revisionNumber: number, ...severities: IssueSeverity[]) => ({
  revisionNumber,
  issues: severities.map((severity) => ({ severity })),
});
const sub = (reviews: ReturnType<typeof rev>[], status: SubmissionStatus = "NEEDS_REVISION") => ({
  status,
  reviews,
});

describe("countOpenCriticalIssues", () => {
  it("excludes critical issues resolved in a later revision", () => {
    expect(countOpenCriticalIssues([sub([rev(1, "CRITICAL", "MAJOR"), rev(2, "MAJOR")])])).toBe(0);
  });

  it("does not double-count an issue that persists across revisions", () => {
    expect(countOpenCriticalIssues([sub([rev(1, "CRITICAL"), rev(2, "CRITICAL")])])).toBe(1);
  });

  it("counts critical issues introduced in the latest revision", () => {
    expect(countOpenCriticalIssues([sub([rev(1, "MINOR"), rev(2, "CRITICAL", "CRITICAL")])])).toBe(2);
  });

  it("picks the latest revision regardless of array order", () => {
    const reviews = [rev(2, "MAJOR"), rev(10), rev(1, "CRITICAL")];
    expect(countOpenCriticalIssues([sub(reviews)])).toBe(0);
    expect(countOpenCriticalIssues([sub([...reviews].reverse())])).toBe(0);
  });

  it("returns 0 for no submissions and for submissions without reviews", () => {
    expect(countOpenCriticalIssues([])).toBe(0);
    expect(countOpenCriticalIssues([sub([])])).toBe(0);
  });

  it("sums each submission's own latest revision", () => {
    expect(
      countOpenCriticalIssues([
        sub([rev(1, "CRITICAL"), rev(2, "MINOR")]),
        sub([rev(1, "CRITICAL", "CRITICAL")]),
        sub([]),
        sub([rev(1), rev(2), rev(3, "CRITICAL", "MAJOR")]),
      ])
    ).toBe(3);
  });

  it("only counts submissions that currently need revision", () => {
    expect(
      countOpenCriticalIssues([sub([rev(1, "CRITICAL")], "REVIEWED"), sub([rev(1, "CRITICAL")], "DRAFT")])
    ).toBe(0);
  });
});

describe("getOpenCriticalIssueCount", () => {
  beforeEach(() => mockFindMany.mockReset());

  it("is scoped to the workspace and loads only each submission's latest review", async () => {
    mockFindMany.mockResolvedValue([sub([rev(2, "CRITICAL")]), sub([rev(3)])]);

    await expect(getOpenCriticalIssueCount("ws-1")).resolves.toBe(1);

    const args = mockFindMany.mock.calls[0][0];
    expect(args.where).toEqual({ workspaceId: "ws-1", status: "NEEDS_REVISION" });
    expect(args.select.reviews).toMatchObject({ orderBy: { revisionNumber: "desc" }, take: 1 });
    expect(args.select.reviews.where).toBeUndefined();
  });
});
