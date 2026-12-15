import { expect, test } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import { PASSWORD, account, admin, clearFaults, db, emailCount, emailLink, newEmail, openLink, setFaults, signIn } from "./support";

const NEW_PASSWORD = "another-long-enough-password";
const changeLink = (email: string) => emailLink(email, "Confirm your email change");

const workspaceOf = async (userId: string) =>
  (await db.workspaceMember.findFirstOrThrow({ where: { userId }, include: { workspace: true } })).workspace;

async function openSettings(page: Page) {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
}

async function fresh(browser: Browser) {
  return (await browser.newContext()).newPage();
}

test.afterEach(() => clearFaults());

test("is reached from the navigation, also on a phone", async ({ browser }) => {
  const { page } = await account(browser, "nav");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL("/settings");
  await expect(page.getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");

  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("saves a display name, shows it as text in the sidebar, and can remove it", async ({ browser }) => {
  const { page, id } = await account(browser, "name");
  await openSettings(page);
  const name = "Ada <b>Lovelace</b>";
  await page.getByLabel("Display name").fill(name);
  await page.getByRole("button", { name: "Save" }).first().click();
  await expect(page.getByText("Name saved.")).toBeVisible();
  await expect(page.locator("header").getByText(name, { exact: true })).toBeVisible();
  expect((await db.user.findUniqueOrThrow({ where: { id } })).name).toBe(name);

  await page.getByLabel("Display name").fill("   ");
  await page.getByRole("button", { name: "Save" }).first().click();
  await expect(page.getByText("Name removed.")).toBeVisible();
  expect((await db.user.findUniqueOrThrow({ where: { id } })).name).toBeNull();
});

test("renames the owner's workspace and no one else's", async ({ browser }) => {
  const alice = await account(browser, "rename-a");
  const bob = await account(browser, "rename-b");
  const bobsName = (await workspaceOf(bob.id)).name;

  await openSettings(alice.page);
  await alice.page.getByLabel("Workspace name").fill("   ");
  await alice.page.getByRole("button", { name: "Save" }).nth(1).click();
  await expect(alice.page.getByText("Workspace name can't be empty.")).toBeVisible();

  await alice.page.getByLabel("Workspace name").fill("Alice Permits");
  await alice.page.getByRole("button", { name: "Save" }).nth(1).click();
  await expect(alice.page.getByText("Workspace renamed.")).toBeVisible();
  expect((await workspaceOf(alice.id)).name).toBe("Alice Permits");
  expect((await workspaceOf(bob.id)).name).toBe(bobsName);
});

test("refuses to rename for a member who isn't the owner", async ({ browser }) => {
  const { page, id } = await account(browser, "member");
  const before = (await workspaceOf(id)).name;
  await openSettings(page);

  // The role changes after the form was loaded, so only the server can refuse
  await db.workspaceMember.updateMany({ where: { userId: id }, data: { role: "MEMBER" } });
  await page.getByLabel("Workspace name").fill("Taken over");
  await page.getByRole("button", { name: "Save" }).nth(1).click();
  await expect(page.getByText("Only the workspace owner can rename it.")).toBeVisible();
  expect((await workspaceOf(id)).name).toBe(before);

  await page.reload();
  await expect(page.getByLabel("Workspace name")).toHaveCount(0);
});

test.describe("sensitive forms", () => {
  test("stay closed until asked, so nothing is filled in on load", async ({ browser }) => {
    const { page } = await account(browser, "closed");
    await openSettings(page);
    await expect(page.getByLabel("New email")).toHaveCount(0);
    await expect(page.locator("input[type=password]")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Change email" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Change password" })).toBeVisible();
  });

  test("Cancel closes the email form and clears what was typed", async ({ browser }) => {
    const { email, page } = await account(browser, "cancel-email");
    await openSettings(page);
    await page.getByRole("button", { name: "Change email" }).click();
    const form = page.getByRole("form", { name: "Change email" });
    await expect(page.getByLabel("New email")).toBeFocused();
    await expect(page.getByLabel("New email")).toHaveAttribute("autocomplete", "off");
    await expect(form.locator("input[autocomplete=username]")).toHaveValue(email);

    await page.getByLabel("New email").fill("someone@example.test");
    await page.getByLabel("Current password").fill("typed-secret");
    await page.getByRole("button", { name: "Send confirmation links" }).click();
    await expect(page.getByText("Your current password is incorrect.")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();

    await expect(form).toHaveCount(0);
    await expect(page.getByText("Your current password is incorrect.")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Change email" })).toBeFocused();
    await page.getByRole("button", { name: "Change email" }).click();
    await expect(page.getByLabel("New email")).toHaveValue("");
    await expect(page.getByLabel("Current password")).toHaveValue("");
  });

  test("Cancel closes the password form and clears what was typed", async ({ browser }) => {
    const { page } = await account(browser, "cancel-password");
    await openSettings(page);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByLabel("Current password")).toBeFocused();
    await page.getByLabel("Current password").fill("typed-secret");
    await page.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
    await page.getByLabel("Confirm new password").fill(NEW_PASSWORD);
    await page.getByRole("button", { name: "Cancel" }).click();

    await expect(page.locator("input[type=password]")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Change password" })).toBeFocused();
    await page.getByRole("button", { name: "Change password" }).click();
    for (const label of ["Current password", "Confirm new password"]) await expect(page.getByLabel(label)).toHaveValue("");
    await expect(page.getByLabel("New password", { exact: true })).toHaveValue("");
  });

  test("password fields can be shown and hidden, one at a time", async ({ browser }) => {
    const { page } = await account(browser, "reveal");
    await openSettings(page);
    await page.getByRole("button", { name: "Change password" }).click();
    const toggles = page.getByRole("button", { name: "Show password" });
    await expect(toggles).toHaveCount(3);
    const current = page.getByLabel("Current password");
    await current.fill("typed-secret");

    await expect(toggles.first()).toHaveAttribute("aria-pressed", "false");
    await expect(toggles.first()).toHaveAttribute("aria-controls", "password-current");
    await toggles.first().click();
    await expect(toggles.first()).toHaveAttribute("aria-pressed", "true");
    await expect(current).toHaveAttribute("type", "text");
    await expect(current).toHaveValue("typed-secret");
    await expect(page.getByLabel("New password", { exact: true })).toHaveAttribute("type", "password");

    await toggles.first().focus();
    await page.keyboard.press("Enter");
    await expect(current).toHaveAttribute("type", "password");

    // Hidden again after the form is closed and opened
    await toggles.first().click();
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByLabel("Current password")).toHaveAttribute("type", "password");
  });

  test("submit buttons use the primary style, and open forms fit a phone", async ({ browser }) => {
    const { page } = await account(browser, "primary");
    await openSettings(page);
    await page.getByRole("button", { name: "Change email" }).click();
    await page.getByRole("button", { name: "Change password" }).click();
    for (const name of ["Send confirmation links", "Update password"]) {
      await expect(page.getByRole("button", { name })).toHaveClass(/\bbg-primary\b/);
    }
    for (const save of await page.getByRole("button", { name: "Save", exact: true }).all()) {
      await expect(save).toHaveClass(/\bbg-primary\b/);
    }
    for (const cancel of await page.getByRole("button", { name: "Cancel" }).all()) {
      await expect(cancel).not.toHaveClass(/\bbg-primary\b/);
    }

    await page.setViewportSize({ width: 390, height: 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test.describe("password", () => {
  async function submit(page: Page, current: string, next: string, confirm = next) {
    const open = page.getByRole("button", { name: "Change password" });
    if (await open.isVisible()) await open.click();
    await page.getByLabel("Current password").fill(current);
    await page.getByLabel("New password", { exact: true }).fill(next);
    await page.getByLabel("Confirm new password").fill(confirm);
    await page.getByRole("button", { name: "Update password" }).click();
  }

  test("changes after checking the current one, and signs out other devices", async ({ browser }) => {
    const { email, id, page } = await account(browser, "password");
    const other = await fresh(browser);
    await signIn(other, email);
    await expect(other).toHaveURL("/dashboard");
    const hashBefore = await db.$queryRaw<{ h: string }[]>`SELECT encrypted_password AS h FROM auth.users WHERE id = ${id}::uuid`;

    await openSettings(page);
    await submit(page, "not-the-current-password", NEW_PASSWORD);
    await expect(page.getByText("Your current password is incorrect.")).toBeVisible();
    await submit(page, PASSWORD, "only-fourteen!");
    await expect(page.getByText("Use at least 15 characters.")).toBeVisible();
    await submit(page, PASSWORD, NEW_PASSWORD, `${NEW_PASSWORD}x`);
    await expect(page.getByText("The new passwords don't match.")).toBeVisible();
    const hashAfterFailures = await db.$queryRaw<{ h: string }[]>`SELECT encrypted_password AS h FROM auth.users WHERE id = ${id}::uuid`;
    expect(hashAfterFailures[0].h).toBe(hashBefore[0].h);

    await submit(page, PASSWORD, NEW_PASSWORD);
    await expect(page.getByText("Password changed. You were signed out on your other devices.")).toBeVisible();
    await expect(page.getByLabel("New password", { exact: true })).toHaveCount(0);

    await page.reload();
    await expect(page).toHaveURL("/settings");
    await other.goto("/submissions");
    await expect(other).toHaveURL("/login");

    await signIn(other, email, PASSWORD);
    await expect(other.getByText("Incorrect email or password.")).toBeVisible();
    await signIn(other, email, NEW_PASSWORD);
    await expect(other).toHaveURL("/dashboard");
  });

  for (const logout of [503, "network", 403] as const) {
    test(`says the sign-out of other devices isn't confirmed when it fails (${logout})`, async ({ browser }) => {
      const { email, page } = await account(browser, "password-logout");
      const other = await fresh(browser);
      await signIn(other, email);
      await expect(other).toHaveURL("/dashboard");

      await openSettings(page);
      setFaults({ logout });
      await submit(page, PASSWORD, NEW_PASSWORD);
      await expect(page.getByText("Password changed. We couldn't confirm that your other devices were signed out.")).toBeVisible();
      await expect(page.getByText(/You were signed out on|raw Supabase detail/)).toHaveCount(0);
      clearFaults();

      // This session goes on, and updateUser() had already ended the other one
      await page.reload();
      await expect(page).toHaveURL("/settings");
      await other.goto("/submissions");
      await expect(other).toHaveURL("/login");

      // As the message says, Sign out ends every session
      await signIn(other, email, NEW_PASSWORD);
      await expect(other).toHaveURL("/dashboard");
      await page.getByRole("button", { name: "Sign out" }).first().click();
      await expect(page).toHaveURL("/login");
      await other.goto("/submissions");
      await expect(other).toHaveURL("/login");
    });
  }
});

test.describe("email", () => {
  test("changes after both addresses confirm, in any browser", async ({ browser }) => {
    const { email: oldEmail, id, page } = await account(browser, "email-old");
    const newAddress = newEmail("email-new");

    await openSettings(page);
    await page.getByRole("button", { name: "Change email" }).click();
    await page.getByLabel("New email").fill(newAddress);
    await page.getByLabel("Current password").fill(PASSWORD);
    await page.getByRole("button", { name: "Send confirmation links" }).click();
    await expect(page.getByText(`We sent a link to ${oldEmail} and to ${newAddress}`)).toBeVisible();
    await page.reload();
    await expect(page.getByText(`Waiting for confirmation of ${newAddress}`)).toBeVisible();

    const toNew = await changeLink(newAddress);
    const toOld = await changeLink(oldEmail);

    const first = await fresh(browser);
    await openLink(first, toNew);
    await expect(first.getByRole("heading", { name: "One address confirmed" })).toBeVisible();
    expect((await db.user.findUniqueOrThrow({ where: { id } })).email).toBe(oldEmail);

    const second = await fresh(browser);
    await openLink(second, toOld);
    await expect(second).toHaveURL("/settings?notice=email_changed");
    await expect(second.getByText("Your email address was changed.")).toBeVisible();
    await expect(second.getByText(`Signed in as ${newAddress}.`)).toBeVisible();
    expect((await db.user.findUniqueOrThrow({ where: { id } })).email).toBe(newAddress);

    await openLink(second, toNew);
    await expect(second).toHaveURL("/auth/confirm?result=link_invalid");

    const check = await fresh(browser);
    await signIn(check, oldEmail);
    await expect(check.getByText("Incorrect email or password.")).toBeVisible();
    await signIn(check, newAddress);
    await expect(check).toHaveURL("/dashboard");
  });

  test("sends nothing when the current password is wrong", async ({ browser }) => {
    const { page } = await account(browser, "email-wrong");
    const newAddress = newEmail("email-never");
    await openSettings(page);
    await page.getByRole("button", { name: "Change email" }).click();
    await page.getByLabel("New email").fill(newAddress);
    await page.getByLabel("Current password").fill("not-the-current-password");
    await page.getByRole("button", { name: "Send confirmation links" }).click();
    await expect(page.getByText("Your current password is incorrect.")).toBeVisible();
    expect(await emailCount(newAddress, "Confirm your email change")).toBe(0);
  });

  test("answers the same for an address another account uses, and sends nothing", async ({ browser }) => {
    const { email: taken } = await account(browser, "email-taken-owner");
    const { email, page } = await account(browser, "email-taken-asker");
    await openSettings(page);
    await page.getByRole("button", { name: "Change email" }).click();
    await page.getByLabel("New email").fill(taken);
    await page.getByLabel("Current password").fill(PASSWORD);
    await page.getByRole("button", { name: "Send confirmation links" }).click();
    await expect(page.getByText(`We sent a link to ${email} and to ${taken}`)).toBeVisible();
    expect(await emailCount(taken, "Confirm your email change")).toBe(0);
    expect(await emailCount(email, "Confirm your email change")).toBe(0);
  });

  test("catches up when the email was changed outside the app", async ({ browser }) => {
    const { id, page } = await account(browser, "elsewhere");
    const changed = newEmail("elsewhere-new");
    await admin.auth.admin.updateUserById(id, { email: changed, email_confirm: true });
    await page.goto("/dashboard");
    await expect.poll(async () => (await db.user.findUniqueOrThrow({ where: { id } })).email).toBe(changed);
  });

  test("an old address left behind doesn't block the next account that uses it", async ({ browser }) => {
    const { id: aliceId, email: released } = await account(browser, "stale-a");
    const moved = newEmail("stale-moved");
    // Changed in Supabase only, so Alice's row still has the old address
    await admin.auth.admin.updateUserById(aliceId, { email: moved, email_confirm: true });
    expect((await db.user.findUniqueOrThrow({ where: { id: aliceId } })).email).toBe(released);

    const bob = await account(browser, "stale-b", released);
    await expect(bob.page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    expect((await db.user.findUniqueOrThrow({ where: { id: bob.id } })).email).toBe(released);
    expect((await db.user.findUniqueOrThrow({ where: { id: aliceId } })).email).toBe(moved);
  });
});
