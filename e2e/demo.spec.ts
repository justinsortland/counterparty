import { expect, expectNoSidewaysScroll, test } from "./test";

const ADU = "/demo/submissions/maple-street-adu";

test("walks from the dashboard to the comparison and back out", async ({ page }) => {
  await page.goto("/demo");
  await page.getByRole("link", { name: "See what changed" }).click();
  await expect(page).toHaveURL(`${ADU}/compare?from=1&to=2`);
  await page.getByRole("link", { name: "← Submission" }).click();
  await expect(page).toHaveURL(ADU);
  await page.getByRole("link", { name: "Submissions", exact: true }).click();
  await expect(page).toHaveURL("/demo/submissions");
  await page.getByRole("link", { name: "Exit demo" }).click();
  await expect(page).toHaveURL("/");
});

test("fits the screen on every page", async ({ page }) => {
  for (const path of ["/demo", "/demo/submissions", ADU, `${ADU}/compare`, `${ADU}/report`]) {
    await page.goto(path);
    await expectNoSidewaysScroll(page);
  }
});

test("searches, filters, sorts, and keeps the list state", async ({ page }) => {
  await page.goto("/demo/submissions");
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(5);
  await page.getByLabel("Search by title").fill("re");
  await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(2);
  await page.getByLabel("Filter by status").selectOption("REVIEWED");
  await expect(page).toHaveURL(/status=REVIEWED/);
  await page.getByRole("link", { name: /^Title/ }).click();
  await expect(page).toHaveURL(/q=re.*status=REVIEWED.*sort=title/);
  await rows.getByRole("link").first().click();
  await page.getByRole("link", { name: "← Submissions" }).click();
  await expect(page).toHaveURL(/q=re.*status=REVIEWED.*sort=title/);
  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(rows).toHaveCount(5);
});

test("shows the verdict and next steps before project details", async ({ page }) => {
  await page.goto(ADU);
  const steps = page.getByRole("heading", { name: "Recommended next steps" });
  const project = page.locator("details", { has: page.getByRole("heading", { name: "Project information" }) });
  await expect(page.getByText("Conditional", { exact: true })).toBeInViewport();
  expect((await steps.boundingBox())!.y).toBeLessThan(900);
  await expect(project.getByText("Scope of Work")).toBeHidden();
  await project.locator("summary").click();
  await expect(project.getByText("This sample address is fictional")).toBeVisible();
});

test.describe("revision comparison", () => {
  test("places the two revisions side by side on desktop and stacks them on mobile", async ({ page, isMobile }) => {
    await page.goto(`${ADU}/compare`);
    const pair = page.locator("li", { hasText: "Setbacks" });
    const earlier = (await pair.getByText("Was critical").boundingBox())!;
    const later = (await pair.getByText("No longer reported").boundingBox())!;
    if (isMobile) {
      expect(later.y).toBeGreaterThan(earlier.y + earlier.height);
      // Stacked pairs need their own visible label to show which revision is which
      expect((await pair.getByText("Current: revision 2").boundingBox())!.width).toBeGreaterThan(50);
    } else {
      expect(later.x).toBeGreaterThan(earlier.x + earlier.width);
      expect(Math.abs(later.y - earlier.y)).toBeLessThan(10);
    }
  });

  test("summarizes changes and never shows a resolved issue as active", async ({ page }) => {
    await page.goto(`${ADU}/compare`);
    await expect(page.getByRole("list", { name: "Issue changes" }).getByRole("listitem")).toHaveText([
      "2Resolved",
      "2Still open",
      "1New",
    ]);
    await expect(page.getByText("Critical", { exact: true })).toHaveCount(0);
    await expect(page.getByText("ADU to rear property line: 4 ft 6 in. Walkway: 6 ft").first()).toBeVisible();
  });

  test("keeps the order when revisions are chosen backwards", async ({ page }) => {
    await page.goto(`${ADU}/compare`);
    await page.getByLabel("Previous revision").selectOption("2");
    await page.getByLabel("Current revision").selectOption("1");
    await page.getByRole("button", { name: "Compare" }).click();
    await expect(page).toHaveURL(/from=2&to=1/);
    await expect(page.getByRole("heading", { name: "Resolved (2)" })).toBeVisible();
    await expect(page.getByLabel("Previous revision")).toHaveValue("1");
  });
});

test("prints the report without app controls and labels it as a sample", async ({ page }) => {
  await page.goto(`${ADU}/report`);
  await expect(page.getByRole("button", { name: "Print / Save as PDF" })).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("button", { name: "Print / Save as PDF" })).toBeHidden();
  await expect(page.getByRole("navigation")).toBeHidden();
  await expect(page.getByText("Sample document from the Counterparty demo")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Maple Street Backyard ADU" })).toBeVisible();
});

test("prints on white with nothing below the content", async ({ page }) => {
  for (const path of [`${ADU}/report`, `${ADU}/compare`]) {
    await page.goto(path);
    await page.emulateMedia({ media: "print" });
    const printed = await page.evaluate(() => {
      const shell = document.querySelector("main")!.parentElement!;
      const pixel = (el: Element) => {
        const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
        ctx.fillStyle = getComputedStyle(el).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data];
      };
      return { backgrounds: [document.body, shell].map(pixel), minHeight: getComputedStyle(document.body).minHeight };
    });
    expect(printed.backgrounds).toEqual([[255, 255, 255, 255], [255, 255, 255, 255]]);
    expect(printed.minHeight).toMatch(/^(0px|auto)$/);
    await page.emulateMedia({ media: null });
  }
});

test("shows the city and state once in the report header, labeled as fictional", async ({ page }) => {
  await page.goto(`${ADU}/report`);
  await expect(page.getByText("100 Maple Street, Cedar Hollow, CA (fictional)", { exact: true })).toBeVisible();
  await expect(page.getByText("Cedar Hollow, CA")).toHaveCount(1);
});

test("keeps both verdicts and the arrow on one line", async ({ page, isMobile }) => {
  await page.goto("/demo");
  const intro = page.getByRole("region", { name: "Start here: one project, two reviews" });
  const box = async (text: string) => (await intro.getByText(text, { exact: true }).boundingBox())!;
  const [title, before, arrow, after] = [await box("Maple Street Backyard ADU"), await box("Likely Reject"), await box("→"), await box("Conditional")];
  expect(Math.abs(before.y - after.y)).toBeLessThan(2);
  expect(arrow.x).toBeGreaterThan(before.x);
  expect(after.x).toBeGreaterThan(arrow.x);
  if (isMobile) expect(before.y).toBeGreaterThanOrEqual(title.y + title.height);
});

test("returns 404 inside the demo for unknown addresses", async ({ page }) => {
  for (const path of ["/demo/submissions/nope", "/demo/submissions/nope/compare", "/demo/submissions/nope/report", "/demo/nope"]) {
    expect((await page.goto(path))!.status()).toBe(404);
    await expect(page.getByText("Interactive demo · Sample data · Read-only")).toBeVisible();
  }
});
