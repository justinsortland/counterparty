import { expect, test } from "./test";

test("sends signed-out visitors from private pages to sign in", async ({ page }) => {
  for (const path of [
    "/dashboard",
    "/submissions",
    "/submissions/new",
    "/submissions/templates",
    "/submissions/maple-street-adu",
    "/submissions/maple-street-adu/edit",
    "/submissions/maple-street-adu/compare",
    "/submissions/maple-street-adu/report",
    "/settings",
  ]) {
    await page.goto(path);
    await expect(page, path).toHaveURL("/login");
  }
});

// The Supabase address in playwright.config.ts is a closed port, so these pages
// only load if they never contact it.
test("serves the demo to a visitor with a session cookie while Supabase is down", async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: "sb-127-auth-token", value: "stale", url: baseURL! }]);
  for (const path of ["/demo", "/demo/submissions", "/demo/submissions/maple-street-adu"]) {
    const response = await page.goto(path);
    expect(response!.status()).toBe(200);
    expect(response!.headers()["set-cookie"]).toBeUndefined();
  }
});

test("rejects writes sent to the demo", async ({ request }) => {
  const response = await request.post("/demo", { headers: { "Next-Action": "0".repeat(42) } });
  expect(response.ok()).toBe(false);
});
