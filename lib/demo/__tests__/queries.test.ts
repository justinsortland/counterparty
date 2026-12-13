import { describe, expect, it } from "vitest";
import { parseSubmissionFilters } from "@/lib/submissions/list-filters";
import {
  demoListHref,
  getDemoDashboard,
  getDemoSubmission,
  listDemoSubmissions,
  nextDemoSort,
  parseDemoSort,
  safeDemoReturnTo,
} from "../queries";

const DEFAULT = parseDemoSort({});
const ids = (raw: Record<string, string>) =>
  listDemoSubmissions(parseSubmissionFilters(raw), parseDemoSort(raw)).map((s) => s.id);

describe("demo list", () => {
  it("shows everything, newest first, by default", () => {
    expect(ids({})).toEqual([
      "maple-street-adu",
      "alder-bathroom-plumbing",
      "ridgeview-new-home",
      "harbor-panel-upgrade",
      "juniper-kitchen-remodel",
    ]);
  });

  it("searches titles without regard to case or surrounding spaces", () => {
    expect(ids({ q: "  KITCHEN " })).toEqual(["juniper-kitchen-remodel"]);
    expect(ids({ q: "no such project" })).toEqual([]);
  });

  it("filters by each field and combines filters", () => {
    expect(ids({ status: "DRAFT" })).toEqual(["alder-bathroom-plumbing"]);
    expect(ids({ permitType: "ELECTRICAL" })).toEqual(["harbor-panel-upgrade"]);
    expect(ids({ projectType: "REMODEL" })).toEqual(["alder-bathroom-plumbing", "juniper-kitchen-remodel"]);
    expect(ids({ projectType: "REMODEL", status: "REVIEWED" })).toEqual(["juniper-kitchen-remodel"]);
  });

  it("ignores unknown filter and sort values", () => {
    expect(ids({ status: "NOPE", permitType: "x", sort: "constructor", dir: "up" })).toEqual(ids({}));
    expect(parseSubmissionFilters({ q: ["adu", "x"], status: undefined })).toEqual({ q: "adu" });
  });

  it("sorts in both directions", () => {
    const asc = ids({ sort: "title", dir: "asc" });
    expect(asc[0]).toBe("alder-bathroom-plumbing");
    expect(ids({ sort: "title", dir: "desc" })).toEqual([...asc].reverse());
    expect(ids({ sort: "reviews" }).slice(0, 2)).toEqual(["maple-street-adu", "juniper-kitchen-remodel"]);
  });

  it("reverses the active column and starts others in their natural direction", () => {
    expect(nextDemoSort(DEFAULT, "updated")).toEqual({ key: "updated", direction: "asc" });
    expect(nextDemoSort(DEFAULT, "title")).toEqual({ key: "title", direction: "asc" });
    expect(nextDemoSort(DEFAULT, "reviews")).toEqual({ key: "reviews", direction: "desc" });
  });

  it("builds list links that round-trip", () => {
    expect(demoListHref({}, DEFAULT)).toBe("/demo/submissions");
    const raw = { q: "a&b", status: "DRAFT", sort: "title", dir: "desc" };
    const href = demoListHref(parseSubmissionFilters(raw), parseDemoSort(raw));
    expect(Object.fromEntries(new URL(href, "http://x").searchParams)).toEqual(raw);
  });
});

describe("demo lookups", () => {
  it("returns nothing for unknown or prototype-like ids", () => {
    for (const id of ["nope", "", "__proto__", "constructor"]) expect(getDemoSubmission(id)).toBeUndefined();
  });

  it("only returns to the demo list", () => {
    expect(safeDemoReturnTo("/demo/submissions?q=adu")).toBe("/demo/submissions?q=adu");
    for (const bad of [undefined, "/submissions", "https://evil.test", "//evil.test", "/demo/submissions/../../x", ["a"]]) {
      expect(safeDemoReturnTo(bad)).toBe("/demo/submissions");
    }
  });

  it("derives dashboard numbers from the fixtures", () => {
    const d = getDemoDashboard();
    expect([d.activeCount, d.needsRevisionCount, d.openCriticalCount]).toEqual([3, 2, 2]);
    expect(d.recentSubmissions).toHaveLength(5);
    expect(d.recentReviews).toHaveLength(5);
    expect(d.recentReviews[0].submission.id).toBe("maple-street-adu");
  });
});
