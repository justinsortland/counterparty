import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// next/image needs the bundler's static image metadata.
vi.mock("@/app/_landing/product-shot", () => ({
  // eslint-disable-next-line @next/next/no-img-element
  ProductShot: ({ alt }: { alt: string }) => <img alt={alt} />,
}));

const { default: LandingPage } = await import("@/app/page");
const page = renderToStaticMarkup(<LandingPage />);
const header = page.slice(page.indexOf("<header"), page.indexOf("</header>"));
const footer = page.slice(page.indexOf("<footer"));

describe("landing page", () => {
  it("leads with the headline and the demo", () => {
    expect(page.match(/<h1/g)).toHaveLength(1);
    const headline = page.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1].replace(/<[^>]*>/g, "");
    expect(headline).toBe("Catch permit issues before you submit.");
    expect(page).toContain("No account required. Explore with sample data.");
    expect(page.match(/href="\/demo"[^>]*>Explore Interactive Demo/g)).toHaveLength(2);
    expect(page).toContain("https://www.youtube.com/watch?v=hC9Pf9LV-sg");
  });

  it("keeps GitHub in the footer and account links in both places", () => {
    expect(page.match(/github\.com/g)).toHaveLength(1);
    expect(footer).toContain("https://github.com/justinsortland/counterparty");
    for (const part of [header, footer]) {
      expect(part).toContain('href="/login"');
      expect(part).toContain('href="/signup"');
    }
  });

  it("offers a way to get in touch", () => {
    expect(page).toContain("Working on a permit application?");
    expect(page).toMatch(/href="mailto:justin@counterparty\.build\?subject=[^"]+"[^>]*>Contact Justin/);
  });

  it("states its limits", () => {
    expect(page).toContain("does not replace official permit review");
    expect(page).toContain("Local coverage is limited today.");
    expect(page).toContain('href="#coverage"');
    expect(page).toContain('id="coverage"');
    expect(page).toContain("not accuracy with a real permit office");
  });

  it("describes every screenshot and uses each one once", () => {
    const alts = [...page.matchAll(/<img alt="([^"]+)"/g)].map((m) => m[1]);
    expect(alts).toHaveLength(4);
    expect(new Set(alts).size).toBe(4);
  });

  it("contains no em dashes", () => expect(page).not.toContain("—"));
});
