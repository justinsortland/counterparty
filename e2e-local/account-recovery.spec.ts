import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  PASSWORD,
  account,
  admin,
  clearFaults,
  confirmationLink,
  db,
  emailCount,
  newEmail,
  openLink,
  resetLink,
  setFaults,
  setPassword,
  signIn,
  signUp,
  visitor,
} from "./support";

const NEW_PASSWORD = "a-brand-new-password-for-tests";
const RESET_SENT = "If an account uses this address, we've sent a link";
const SIGNUP_SENT = "If this address can be used for a new account";

async function requestReset(page: Page, email: string) {
  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByText(RESET_SENT)).toBeVisible();
}

async function choosePassword(page: Page, password: string, confirm = password) {
  await page.getByLabel("New password", { exact: true }).fill(password);
  await page.getByLabel("Confirm new password").fill(confirm);
  await page.getByRole("button", { name: "Change password" }).click();
}

test.afterEach(() => clearFaults());

test.describe("password reset", () => {
  test("resets the password from another browser and signs out every session", async ({ browser }) => {
    const { email, context: first, page: signedIn } = await account(browser, "reset");
    const before = await first.cookies();

    const requester = await (await browser.newContext()).newPage();
    await requestReset(requester, email);

    // Opened somewhere else, with no code verifier from the browser that asked
    const elsewhere = await (await browser.newContext()).newPage();
    await openLink(elsewhere, await resetLink(email));
    await expect(elsewhere).toHaveURL("/reset-password");

    await choosePassword(elsewhere, "only-fourteen!");
    await expect(elsewhere.getByText("Use at least 15 characters.")).toBeVisible();
    await choosePassword(elsewhere, NEW_PASSWORD, `${NEW_PASSWORD}x`);
    await expect(elsewhere.getByText("The passwords don't match.")).toBeVisible();
    await choosePassword(elsewhere, NEW_PASSWORD);
    await expect(elsewhere).toHaveURL("/login?notice=password_updated");
    await expect(elsewhere.getByText("Your password was changed")).toBeVisible();

    // The session from before the reset no longer works, even with its old cookies
    await signedIn.goto("/submissions");
    await expect(signedIn).toHaveURL("/login");
    await first.addCookies(before);
    await signedIn.goto("/submissions");
    await expect(signedIn).toHaveURL("/login");

    // Nor does the session the reset link opened
    await elsewhere.goto("/reset-password");
    await expect(elsewhere.getByRole("heading", { name: "This reset link has expired" })).toBeVisible();

    await signIn(elsewhere, email, PASSWORD);
    await expect(elsewhere.getByText("Incorrect email or password.")).toBeVisible();
    await signIn(elsewhere, email, NEW_PASSWORD);
    await expect(elsewhere).toHaveURL("/dashboard");
  });

  // Supabase's SDK reports 401, 403 and 404 as a successful sign-out
  for (const logout of [503, "network", 401, 403, 404] as const) {
    test(`signs this browser out and promises nothing when Supabase's sign-out fails (${logout})`, async ({ browser }) => {
      const { email, id, page: otherDevice } = await account(browser, "reset-logout");
      // Large enough that the session needs more than one cookie
      await admin.auth.admin.updateUserById(id, { user_metadata: { filler: "x".repeat(4000) } });
      const context = await browser.newContext();
      const page = await context.newPage();
      const cookies = async () => (await context.cookies()).map((c) => c.name);
      await requestReset(page, email);
      await openLink(page, await resetLink(email));
      await expect(page).toHaveURL("/reset-password");
      expect((await cookies()).filter((name) => /-auth-token\.\d+$/.test(name)).length).toBeGreaterThan(1);

      setFaults({ logout });
      await choosePassword(page, NEW_PASSWORD);
      await expect(page.getByText("we couldn't confirm that your other devices were signed out")).toBeVisible();
      await expect(page).toHaveURL("/login?notice=password_updated_unconfirmed");
      await expect(page.getByText(/signed out everywhere|raw Supabase detail/)).toHaveCount(0);
      expect((await cookies()).filter((name) => /-auth-token|cp_recovery/.test(name))).toEqual([]);
      clearFaults();

      await page.goto("/submissions");
      await expect(page).toHaveURL("/login");
      await page.goto("/reset-password");
      await expect(page.getByRole("heading", { name: "This reset link has expired" })).toBeVisible();
      // updateUser() had already ended the other device's session
      await otherDevice.goto("/submissions");
      await expect(otherDevice).toHaveURL("/login");

      // The change itself was kept
      await signIn(page, email, PASSWORD);
      await expect(page.getByText("Incorrect email or password.")).toBeVisible();
      await signIn(page, email, NEW_PASSWORD);
      await expect(page).toHaveURL("/dashboard");
    });
  }

  // Counterparty relies on this when the sign-out after it fails. It is done by
  // the Auth server, so an upgrade could change it.
  test("updateUser alone ends every other session when the password changes", async ({ browser }) => {
    const { email, id } = await account(browser, "update-user");
    const { data: link } = await admin.auth.admin.generateLink({ type: "recovery", email });
    const recovery = visitor();
    await recovery.auth.verifyOtp({ type: "recovery", token_hash: link.properties!.hashed_token });
    const normal = visitor();
    await normal.auth.signInWithPassword({ email, password: PASSWORD });

    let password = PASSWORD;
    for (const [changer, name] of [[recovery, "recovery"], [normal, "password"]] as const) {
      if (name === "password") await normal.auth.signInWithPassword({ email, password });
      const other = visitor();
      const { data } = await other.auth.signInWithPassword({ email, password });
      password = `${NEW_PASSWORD}-${name}`;
      expect((await changer.auth.updateUser({ password })).error).toBeNull();

      expect((await other.auth.getUser(data.session!.access_token)).data.user).toBeNull();
      expect((await visitor().auth.refreshSession({ refresh_token: data.session!.refresh_token })).data.session).toBeNull();
      expect((await changer.auth.getUser()).data.user?.id).toBe(id);
      const [{ n }] = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM auth.sessions WHERE user_id = ${id}::uuid`;
      expect(n).toBe(1);
    }
  });

  test("a reset link works once", async ({ browser }) => {
    const { email } = await account(browser, "reset-once");
    const page = await (await browser.newContext()).newPage();
    await requestReset(page, email);
    const link = await resetLink(email);

    await openLink(page, link);
    await expect(page).toHaveURL("/reset-password");

    const again = await (await browser.newContext()).newPage();
    await openLink(again, link);
    await expect(again).toHaveURL("/forgot-password?error=link_invalid");
    await expect(again.getByText("That link is invalid, expired, or already used")).toBeVisible();
  });

  test("refuses an expired reset link", async ({ browser }) => {
    const { email, id } = await account(browser, "reset-expired");
    const page = await (await browser.newContext()).newPage();
    await requestReset(page, email);
    const link = await resetLink(email);

    // Reset links last an hour
    await db.$executeRaw`UPDATE auth.users SET recovery_sent_at = now() - interval '2 hours' WHERE id = ${id}::uuid`;
    await openLink(page, link);
    await expect(page).toHaveURL("/forgot-password?error=link_invalid");
  });

  test("a mail scanner that opens a reset link doesn't use it up", async ({ browser, playwright }) => {
    const { email } = await account(browser, "reset-scanner");
    const page = await (await browser.newContext()).newPage();
    await requestReset(page, email);
    const link = await resetLink(email);

    const scanner = await playwright.request.newContext();
    expect((await scanner.get(link)).status()).toBe(200);
    await scanner.dispose();

    await openLink(page, link);
    await expect(page).toHaveURL("/reset-password");
  });

  test("answers the same for unknown addresses and repeated requests", async ({ browser, page }) => {
    const unknown = newEmail("nobody");
    await requestReset(page, unknown);
    expect(await emailCount(unknown, "Reset your password")).toBe(0);

    // A second request straight away is rate limited by Supabase only when the
    // account exists. The page must not show the difference.
    const { email } = await account(browser, "reset-twice");
    await requestReset(page, email);
    await requestReset(page, email);
  });

  test("refuses to change the password of a session that didn't come from a reset link", async ({ browser }) => {
    const { context, page } = await account(browser, "reset-forged");
    await page.goto("/reset-password");
    await expect(page.getByRole("heading", { name: "This reset link has expired" })).toBeVisible();

    // Even with the reset cookie set to this session's own id
    const session = (await context.cookies()).filter((c) => /auth-token/.test(c.name)).sort((a, b) => a.name.localeCompare(b.name));
    const { access_token } = JSON.parse(Buffer.from(session.map((c) => c.value).join("").replace(/^base64-/, ""), "base64url").toString());
    const { session_id } = JSON.parse(Buffer.from(access_token.split(".")[1], "base64url").toString());
    await context.addCookies([{ name: "cp_recovery", value: session_id, url: "http://localhost:3000/reset-password" }]);
    await page.goto("/reset-password");
    await expect(page.getByRole("heading", { name: "This reset link has expired" })).toBeVisible();
  });
});

test.describe("sign-up", () => {
  test("an existing account gets the same answer as a new one, and no email", async ({ browser, page }) => {
    const { email } = await account(browser, "duplicate");
    await signUp(page, email);
    await expect(page.getByText(SIGNUP_SENT)).toBeVisible();
    expect(await emailCount(email, "Confirm your email")).toBe(0);

    // Signing up again before confirming is rate limited only because the account exists
    const pending = newEmail("pending");
    await signUp(page, pending);
    await signUp(page, pending);
    await expect(page.getByText(SIGNUP_SENT)).toBeVisible();
  });

  test("requires 15 characters for a new password", async ({ page }) => {
    const email = newEmail("short");
    await page.goto("/signup");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("only-fourteen!");
    await page.locator("form button[type=submit]").click();
    await expect(page.getByText("Use at least 15 characters.")).toBeVisible();

    // Supabase refuses it too, for a request that skips the page
    const { error } = await visitor().auth.signUp({ email, password: "only-fourteen!" });
    expect(error?.code).toBe("weak_password");
  });

  test("an existing account with a shorter password can still sign in", async ({ browser }) => {
    const { email, id, page } = await account(browser, "legacy");
    await setPassword(id, "short1");
    await page.getByRole("button", { name: "Sign out" }).click();
    await signIn(page, email, "short1");
    await expect(page).toHaveURL("/dashboard");
  });

  test("resends a confirmation email, and only the newest link works", async ({ page, browser }) => {
    const email = newEmail("resend");
    await signUp(page, email);
    const first = await confirmationLink(email);

    // The local stack sends to one address at most once a second
    await page.waitForTimeout(1500);
    await page.getByRole("button", { name: "Resend confirmation email" }).click();
    await expect(page.getByText("we've sent a new link")).toBeVisible();
    await expect(page.getByRole("button", { name: /Send again in \d+s/ })).toBeDisabled();
    const second = await confirmationLink(email, first);

    const other = await (await browser.newContext()).newPage();
    await openLink(other, first);
    await expect(other).toHaveURL("/login?error=link_invalid");
    await openLink(other, second);
    await expect(other).toHaveURL("/dashboard");
  });

  test("the resend page answers the same for any address", async ({ page }) => {
    for (const email of [newEmail("resend-unknown"), (await admin.auth.admin.createUser({ email: newEmail("resend-done"), password: PASSWORD, email_confirm: true })).data.user!.email!]) {
      await page.goto("/resend-confirmation");
      await page.getByLabel("Email").fill(email);
      await page.getByRole("button", { name: "Resend confirmation email" }).click();
      await expect(page.getByText("we've sent a new link")).toBeVisible();
      expect(await emailCount(email, "Confirm your email")).toBe(0);
    }
  });
});
