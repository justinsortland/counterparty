import { expect, expectNoSidewaysScroll, test } from "./test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test("leads with the headline and both calls to action", async ({ page }) => {
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Catch permit issues before you submit.");
  await expect(page.getByRole("link", { name: "Watch Walkthrough" })).toHaveAttribute(
    "href",
    /youtube\.com\/watch\?v=hC9Pf9LV-sg/,
  );
  await expectNoSidewaysScroll(page);
  await page.getByRole("link", { name: "Explore Interactive Demo" }).first().click();
  await expect(page).toHaveURL("/demo");
});

test("loads every product screenshot", async ({ page }) => {
  const images = page.locator("main img");
  await expect(images).toHaveCount(4);
  const tour = page.getByRole("region", { name: "Sample permit reviews" });
  const titles = ["Compare revisions", "Prioritize fixes", "Check documents", "Share the report"];
  for (const [i, title] of titles.entries()) {
    await tour.getByRole("button", { name: title }).click();
    const image = images.nth(i);
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  }
});

test("links to coverage, contact, and account pages", async ({ page }) => {
  await page.getByRole("link", { name: "See what is covered" }).click();
  await expect(page.getByRole("heading", { name: "Limits and current coverage" })).toBeInViewport();
  await expect(page.getByRole("link", { name: "Contact Justin" })).toHaveAttribute(
    "href",
    /^mailto:justin@counterparty\.build\?subject=/,
  );
  await page.getByRole("link", { name: "Get started" }).click();
  await expect(page.getByRole("heading", { name: "Create an account" })).toBeVisible();
});

test("starts keyboard navigation with a skip link", async ({ page }) => {
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
});

test("keeps both hero links on screen at the two-column breakpoint", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.reload();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expectNoSidewaysScroll(page);
  await expect(page.getByRole("link", { name: "Watch Walkthrough" })).toBeInViewport({ ratio: 1 });
});

test("compares the setback and links to the corresponding reviews", async ({ page }) => {
  await page.getByRole("button", { name: "Revision 2" }).click();
  await expect(page.getByText(/4 ft 6 in is 6 in/)).toBeVisible();
  await page.getByRole("button", { name: "Revision 1" }).click();
  await expect(page.getByText(/3 ft is 1 ft short/)).toBeVisible();
  await page.getByRole("link", { name: "Compare the full reviews" }).click();
  await expect(page).toHaveURL("/demo/submissions/maple-street-adu/compare?from=1&to=2");
});

test("respects reduced motion and lets visitors inspect a report", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const tour = page.getByRole("region", { name: "Sample permit reviews" });
  await expect(tour.getByRole("button", { name: "Play tour" })).toBeVisible();
  await tour.getByRole("button", { name: "Previous screenshot" }).click();
  await tour.getByRole("button", { name: "Enlarge Ridgeview review report" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("link")).toHaveAttribute("href", "/demo/submissions/ridgeview-new-home/report");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await tour.getByRole("button", { name: "Next screenshot" }).click();
  await expect(tour.getByRole("button", { name: "Compare revisions" })).toHaveAttribute("aria-pressed", "true");
  await expectNoSidewaysScroll(page);
});
