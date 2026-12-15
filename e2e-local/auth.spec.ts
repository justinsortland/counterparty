import { expect, test } from "@playwright/test";
import { account, confirmationLink, db, newEmail, openLink, signIn, signUp } from "./support";

test("requires email confirmation, then confirms the account in a different browser", async ({ page, browser }) => {
  const email = newEmail("signup");
  await signUp(page, email);

  await signIn(page, email);
  await expect(page.getByText("Confirm your email address before signing in")).toBeVisible();
  await expect(page.getByRole("button", { name: "Resend confirmation email" })).toBeVisible();
  expect(await db.user.count({ where: { email } })).toBe(0);

  // As if the email were opened on another device
  const other = await (await browser.newContext()).newPage();
  await openLink(other, await confirmationLink(email));
  await expect(other).toHaveURL("/dashboard");
  await expect(other.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  expect(await db.workspaceMember.count({ where: { user: { email } } })).toBe(1);
});

test("a mail scanner that opens a confirmation link doesn't use it up", async ({ page, playwright }) => {
  const email = newEmail("scanner");
  await signUp(page, email);
  const link = await confirmationLink(email);

  const scanner = await playwright.request.newContext();
  for (let i = 0; i < 2; i++) expect((await scanner.get(link)).status()).toBe(200);
  await scanner.dispose();

  await openLink(page, link);
  await expect(page).toHaveURL("/dashboard");
});

test("rejects a confirmation link that was already used", async ({ page, browser }) => {
  const email = newEmail("reuse");
  await signUp(page, email);
  const link = await confirmationLink(email);
  await openLink(page, link);
  await expect(page).toHaveURL("/dashboard");

  const other = await (await browser.newContext()).newPage();
  await openLink(other, link);
  await expect(other).toHaveURL("/login?error=link_invalid");
  await expect(other.getByText("That link is invalid, expired, or already used")).toBeVisible();
});

test("explains a used confirmation link to someone already signed in", async ({ page }) => {
  const email = newEmail("reuse-signed-in");
  await signUp(page, email);
  const link = await confirmationLink(email);
  await openLink(page, link);
  await expect(page).toHaveURL("/dashboard");

  await openLink(page, link);
  await expect(page).toHaveURL("/auth/confirm?result=link_invalid");
  await expect(page.getByText("It is invalid, expired, or already used.")).toBeVisible();
  await expect(page.getByText(`You're signed in as ${email}`)).toBeVisible();
  await page.getByRole("link", { name: "Go to the dashboard" }).click();
  await expect(page).toHaveURL("/dashboard");
});

test("rejects incomplete and forged confirmation links", async ({ page }) => {
  await page.goto("/auth/confirm?type=email&token_hash=abc");
  await expect(page.getByRole("heading", { name: "This link doesn't work" })).toBeVisible();

  await openLink(page, `/auth/confirm?type=email&token_hash=${"0".repeat(56)}`);
  await expect(page).toHaveURL("/login?error=link_invalid");
});

test("keeps older confirmation links on this site and reports when they fail", async ({ page, request }) => {
  for (const next of ["//evil.example", "https://evil.example", "/\\evil.example"]) {
    const response = await request.get(`/auth/callback?code=not-a-code&next=${encodeURIComponent(next)}`, { maxRedirects: 0 });
    expect(new URL(response.headers().location).origin).toBe("http://localhost:3000");
  }
  await page.goto("/auth/callback?code=not-a-code");
  await expect(page).toHaveURL("/login?error=confirmation_failed");
  await expect(page.getByText("That confirmation link is invalid, expired, or already used")).toBeVisible();
});

test("rejects a wrong password", async ({ browser, page }) => {
  const { email } = await account(browser, "wrong");
  await signIn(page, email, "not-the-password");
  await expect(page.getByText("Incorrect email or password.")).toBeVisible();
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
