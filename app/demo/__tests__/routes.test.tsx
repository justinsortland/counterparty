import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_SUBMISSIONS } from "@/lib/demo/fixtures";

const nav = vi.hoisted(() => ({ pathname: "/demo", search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(nav.search),
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock("next/link", () => ({
  default: ({ href, className, children }: { href: string; className?: string; children: React.ReactNode }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

const { default: DemoLayout } = await import("../layout");
const { default: Dashboard } = await import("../page");
const { default: List } = await import("../submissions/page");
const detail = await import("../submissions/[id]/page");
const compare = await import("../submissions/[id]/compare/page");
const report = await import("../submissions/[id]/report/page");
const { default: CatchAll } = await import("../[...rest]/page");
const { default: DemoNotFound } = await import("../not-found");

const html = (node: React.ReactNode) => renderToStaticMarkup(<DemoLayout>{node}</DemoLayout>);
const props = (id: string, search: Record<string, string> = {}) => ({
  params: Promise.resolve({ id }),
  searchParams: Promise.resolve(search),
});
const ADU = "maple-street-adu";

const fetchSpy = vi.fn(() => {
  throw new Error("The demo must not make network requests");
});
beforeEach(() => {
  vi.stubGlobal("fetch", fetchSpy);
  nav.search = "";
});

async function renderEverything(): Promise<string[]> {
  const pages = [html(<Dashboard />), html(await List({ searchParams: Promise.resolve({}) })), html(<DemoNotFound />)];
  for (const s of DEMO_SUBMISSIONS) {
    pages.push(html(await detail.default(props(s.id))));
    if (s.reviews.length > 0) pages.push(html(await report.default(props(s.id))));
    if (s.reviews.length > 1) pages.push(html(await compare.default(props(s.id))));
  }
  return pages;
}

describe("demo routes", () => {
  it("renders every page without network access, forms that post, or file controls", async () => {
    for (const page of await renderEverything()) {
      expect(page).toContain("Interactive demo · Sample data · Read-only");
      expect(page).not.toMatch(/type="file"|method="post"|<form[^>]* action=|javascript:/i);
      expect(page).not.toMatch(/>(Edit|Delete|Duplicate|Remove|Upload|Request Review|Save as template)</);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps every link inside the demo except exit and sign-up", async () => {
    const hrefs = (await renderEverything())
      .flatMap((page) => [...page.matchAll(/href="([^"]*)"/g)])
      .map((m) => m[1].replace(/&amp;/g, "&"));
    const leaving = new Set(hrefs.filter((h) => !/^(#|\/demo(?:[/?]|$))/.test(h)));
    expect(leaving).toEqual(new Set(["/", "/signup"]));
  });

  it("links the dashboard straight to the featured comparison", () => {
    const page = html(<Dashboard />);
    expect(page).toContain(`href="/demo/submissions/${ADU}/compare?from=1&amp;to=2"`);
    expect(page).toMatch(/Likely Reject.*Conditional/);
  });

  it("filters and marks the sorted column", async () => {
    const page = html(await List({ searchParams: Promise.resolve({ q: "adu", sort: "title", dir: "desc" }) }));
    expect(page).toContain("Maple Street Backyard ADU");
    expect(page).not.toContain("Harbor Lane Panel Upgrade");
    expect(page).toContain('aria-sort="descending"');
    expect(html(await List({ searchParams: Promise.resolve({ q: "zzz" }) }))).toContain("No submissions match your search.");
  });

  it("shows issues, evidence, next steps and the sample label on a submission", async () => {
    const page = html(await detail.default(props(ADU, { returnTo: "/demo/submissions?q=adu" })));
    for (const text of ["Illustrative sample, written by hand", "Evidence", "What to do next", "Revision 1", "Revision 2", "Missing documents", "Recommended next steps"]) {
      expect(page).toContain(text);
    }
    expect(page).toContain('href="/demo/submissions?q=adu"');
    expect(page).not.toMatch(/Model:|Prompt:/);
  });

  it("compares revisions and labels printed pages as samples", async () => {
    const page = html(await compare.default(props(ADU, { from: "1", to: "2" })));
    for (const text of ["Resolved (2)", "Still open (2)", "New (1)", "No longer missing", "Still missing"]) {
      expect(page).toContain(text);
    }
    // The resolved setback keeps its earlier severity as text and shows the revised drawing
    expect(page).toContain("Was critical");
    expect(page).not.toMatch(/bg-red-50[^>]*>Critical</);
    expect(page).toContain("Site Plan - Rev B.pdf");
    expect(page).toContain("ADU to rear property line: 4 ft 6 in");
    // Choosing the revisions backwards doesn't turn open issues into resolved ones
    expect(html(await compare.default(props(ADU, { from: "2", to: "1" })))).toBe(page);
    expect(page).toContain("Sample document from the Counterparty demo");
    expect(html(await report.default(props(ADU)))).toContain("Sample document from the Counterparty demo");
  });

  it("returns not found for unknown ids on every route", async () => {
    for (const route of [detail, compare, report]) {
      await expect(route.default(props("nope"))).rejects.toThrow("NOT_FOUND");
      await expect(route.generateMetadata(props("nope"))).rejects.toThrow("NOT_FOUND");
    }
    expect(() => CatchAll()).toThrow("NOT_FOUND");
  });

  it("sends submissions without enough reviews back to their detail page", async () => {
    const back = (id: string) => `REDIRECT /demo/submissions/${id}`;
    await expect(report.default(props("alder-bathroom-plumbing"))).rejects.toThrow(back("alder-bathroom-plumbing"));
    await expect(compare.default(props("harbor-panel-upgrade"))).rejects.toThrow(back("harbor-panel-upgrade"));
  });
});
