import { test as base, expect } from "@playwright/test";
import type { Page } from "@playwright/test";

// Every test fails if the page throws, or asks any other origin for anything.
export const test = base.extend<{ isolation: void }>({
  isolation: [
    async ({ page, baseURL }, use) => {
      const problems: string[] = [];
      page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
      page.on("request", (request) => {
        if (new URL(request.url()).origin !== baseURL) problems.push(`request: ${request.url()}`);
      });
      await use();
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

export async function expectNoSidewaysScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}
