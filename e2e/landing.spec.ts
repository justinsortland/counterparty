import { expect, expectNoSidewaysScroll, test } from "./test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test("leads with the headline and both calls to action", async ({ page }) => {
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Catch permit issues before you submit.");
  await expect(page.getByRole("link", { name: "Watch Walkthrough" })).toHaveAttribute("href", /youtube\.com\/watch\?v=hC9Pf9LV-sg/);
  await expectNoSidewaysScroll(page);
  await page.getByRole("link", { name: "Explore Interactive Demo" }).first().click();
  await expect(page).toHaveURL("/demo");
});

test("loads every product screenshot", async ({ page }) => {
  const images = page.locator("main img");
  await expect(images).toHaveCount(4);
  for (const image of await images.all()) {
    await image.scrollIntoViewIfNeeded();
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  }
});

test("links to coverage, contact, and account pages", async ({ page }) => {
  await page.getByRole("link", { name: "See what is covered" }).click();
  await expect(page.getByRole("heading", { name: "Limits and current coverage" })).toBeInViewport();
  await expect(page.getByRole("link", { name: "Contact Justin" })).toHaveAttribute("href", /^mailto:jssortland20@gmail\.com\?subject=/);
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
