import { expect, test } from "@playwright/test";
import { account, confirmationLink, db, newEmail, signIn, signUp } from "./support";

test("requires email confirmation, then signs the new user in through the link", async ({ page }) => {
  const email = newEmail("signup");
  await signUp(page, email);

  await signIn(page, email);
  await expect(page.getByText("Email not confirmed")).toBeVisible();
  expect(await db.user.count({ where: { email } })).toBe(0);

  // The link only works in the browser that signed up, as with a real email
  await page.goto(await confirmationLink(email));
  await expect(page).toHaveURL("/dashboard");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  expect(await db.workspaceMember.count({ where: { user: { email } } })).toBe(1);
});

test("rejects a confirmation link that was already used", async ({ page, browser }) => {
  const email = newEmail("reuse");
  await signUp(page, email);
  const link = await confirmationLink(email);
  await page.goto(link);
  await expect(page).toHaveURL("/dashboard");

  const other = await (await browser.newContext()).newPage();
  await other.goto(link);
  await expect(other).toHaveURL(/\/login\?error=confirmation_failed/);
});

test("rejects a wrong password", async ({ browser, page }) => {
  const { email } = await account(browser, "wrong");
  await signIn(page, email, "not-the-password");
  await expect(page.getByText("Invalid login credentials")).toBeVisible();
  await page.goto("/dashboard");
  await expect(page).toHaveURL("/login");
});

test("keeps the session across reloads and refreshes an expired token", async ({ browser }) => {
  const { context, page } = await account(browser, "session");
  const sessionCookie = async () =>
    (await context.cookies()).filter((c) => /auth-token/.test(c.name)).sort((a, b) => a.name.localeCompare(b.name));
  const decode = (value: string) => JSON.parse(Buffer.from(value.replace(/^base64-/, ""), "base64url").toString());

  await page.reload();
  await expect(page).toHaveURL("/dashboard");

  const cookies = await sessionCookie();
  const session = decode(cookies.map((c) => c.value).join(""));
  // Mark the access token as expired, so the server has to use the refresh token
  const expired = `base64-${Buffer.from(JSON.stringify({ ...session, expires_at: 1, expires_in: -1 })).toString("base64url")}`;
  await context.clearCookies({ name: /auth-token/ });
  const base = cookies[0].name.replace(/\.\d+$/, "");
  const parts = expired.match(/.{1,3180}/g)!;
  await context.addCookies(
    parts.map((value, i) => ({ ...cookies[0], name: parts.length > 1 ? `${base}.${i}` : base, value }))
  );

  await page.goto("/submissions");
  await expect(page).toHaveURL("/submissions");
  await expect(page.getByRole("heading", { name: "Submissions" })).toBeVisible();
  const renewed = decode((await sessionCookie()).map((c) => c.value).join(""));
  expect(renewed.refresh_token).not.toBe(session.refresh_token);
  expect(renewed.expires_at).toBeGreaterThan(Date.now() / 1000);
  await page.reload();
  await expect(page).toHaveURL("/submissions");
});

test("signs out and ends the session", async ({ browser }) => {
  const { context, page } = await account(browser, "signout");
  const before = await context.cookies();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/login");
  await page.goto("/submissions");
  await expect(page).toHaveURL("/login");

  // The old cookies no longer work either
  await context.addCookies(before);
  await page.goto("/submissions");
  await expect(page).toHaveURL("/login");
});

test("creates one workspace when a new account's first requests arrive together", async ({ browser }) => {
  const { context, id } = await account(browser, "race");
  const { workspaceId } = await db.workspaceMember.findFirstOrThrow({ where: { userId: id } });
  await db.workspaceMember.deleteMany({ where: { userId: id } });
  await db.workspace.delete({ where: { id: workspaceId } });
  await db.user.delete({ where: { id } });

  const paths = ["/dashboard", "/submissions", "/submissions/templates", "/submissions/new"];
  const responses = await Promise.all([...paths, ...paths].map((path) => context.request.get(path)));
  for (const response of responses) {
    expect(response.status()).toBe(200);
    expect(response.url()).not.toContain("/login");
  }
  expect(await db.workspaceMember.count({ where: { userId: id } })).toBe(1);
});
