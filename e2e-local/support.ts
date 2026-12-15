import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { expect } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { createClient } from "@supabase/supabase-js";

export const PASSWORD = "local-test-password";
const EMAIL_DOMAIN = "integration.example.test";
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const MAILPIT_URL = process.env.LOCAL_MAILPIT_URL!;

export const db = new PrismaClient();
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
export const admin = createClient(SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY!, noSession);
export const visitor = () => createClient(SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, noSession);

export const newEmail = (name: string) => `${name}-${randomUUID().slice(0, 8)}@${EMAIL_DOMAIN}`;

// Accounts these tests created. A deletion scrubs the stored email, so the
// test domain alone can't find them afterwards.
const REGISTRY = path.resolve("test-results-local/test-users.txt");
export const register = (userId: string) => appendFileSync(REGISTRY, `${userId}\n`);
const registered = () => (existsSync(REGISTRY) ? readFileSync(REGISTRY, "utf8").split("\n").filter(Boolean) : []);

export const filesIn = async (workspaceId: string) =>
  (
    await db.$queryRaw<{ name: string }[]>`
      SELECT name FROM storage.objects WHERE bucket_id = 'artifacts' AND starts_with(name, ${`${workspaceId}/`}) ORDER BY name`
  ).map((f) => f.name);

// Removes only what these tests create, so other local accounts are kept.
export async function cleanUp() {
  const ids = registered();
  const deletions = await db.accountDeletion.findMany({ where: { userId: { in: ids } } });
  const members = await db.workspaceMember.findMany({
    where: { OR: [{ user: { email: { endsWith: `@${EMAIL_DOMAIN}` } } }, { userId: { in: ids } }] },
  });
  const workspaceIds = [...new Set([...members.map((m) => m.workspaceId), ...deletions.flatMap((d) => d.workspaceIds)])];
  const workspaceId = { in: workspaceIds };
  const submission = { workspaceId };
  const files = (await Promise.all(workspaceIds.map(filesIn))).flat();
  if (files.length > 0) await admin.storage.from("artifacts").remove(files);
  await db.accountDeletion.deleteMany({ where: { userId: { in: ids } } });
  await db.reviewJob.deleteMany({ where: { submission } });
  await db.reviewIssue.deleteMany({ where: { review: { workspaceId } } });
  await db.review.deleteMany({ where: { workspaceId } });
  await db.artifact.deleteMany({ where: { workspaceId } });
  await db.submission.deleteMany({ where: submission });
  await db.submissionTemplate.deleteMany({ where: { workspaceId } });
  await db.workspaceMember.deleteMany({ where: { workspaceId } });
  await db.workspace.deleteMany({ where: { id: workspaceId } });
  await db.user.deleteMany({ where: { OR: [{ email: { endsWith: `@${EMAIL_DOMAIN}` } }, { id: { in: ids } }] } });
  const { data } = await admin.auth.admin.listUsers({ perPage: 1000 });
  for (const user of data.users) {
    if (user.email?.endsWith(`@${EMAIL_DOMAIN}`)) await admin.auth.admin.deleteUser(user.id);
  }
  writeFileSync(REGISTRY, "");
}

// Faults for the app and the worker (e2e-local/faults.mjs)
type Faults = { auth?: string; storage?: string; logout?: number | "network" };
export const setFaults = (faults: Faults) => writeFileSync(process.env.FAULTS_FILE!, JSON.stringify(faults));
export const clearFaults = () => setFaults({});

// A stand-in for the Anthropic API on this machine. Each request gets the
// next answer in the list; the last one repeats.
export type FakeAnswer = { status: number; body?: unknown } | { hold: Promise<{ status: number; body?: unknown }> };
export async function fakeAnthropic(answers: FakeAnswer[]) {
  let requests = 0;
  const server = createServer(async (request, response) => {
    request.resume();
    const answer = answers[Math.min(requests, answers.length - 1)];
    requests++;
    const { status, body } = "hold" in answer ? await answer.hold : answer;
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body ?? { type: "error", error: { type: "api_error", message: "fake failure" } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    env: { MOCK_REVIEWER: "false", ANTHROPIC_API_KEY: "local-fake-key", ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}` },
    requests: () => requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export const reviewMessage = (payload: object = { verdict: "LIKELY_APPROVE", summary: "Fine.", missingDocs: [], issues: [] }) => ({
  status: 200,
  body: {
    id: "msg_fake",
    type: "message",
    role: "assistant",
    model: "fake",
    content: [{ type: "text", text: JSON.stringify(payload) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  },
});

type MailpitMessage = { ID: string; Subject: string };

async function messages(email: string, subject: string): Promise<MailpitMessage[]> {
  const query = encodeURIComponent(`to:"${email}" subject:"${subject}"`);
  const { messages } = (await (await fetch(`${MAILPIT_URL}/api/v1/search?query=${query}`)).json()) as {
    messages: MailpitMessage[];
  };
  return messages;
}

export const emailCount = async (email: string, subject: string) => (await messages(email, subject)).length;

// The newest link to /auth/confirm in an email with this subject. Pass the link
// you already have to wait for a newer email.
export async function emailLink(email: string, subject: string, previous?: string): Promise<string> {
  let link = "";
  await expect
    .poll(async () => {
      const [newest] = await messages(email, subject);
      if (!newest) return "";
      const message = await (await fetch(`${MAILPIT_URL}/api/v1/message/${newest.ID}`)).json();
      link = (message.HTML as string).match(/href="([^"]+\/auth\/confirm\?[^"]+)"/)?.[1].replaceAll("&amp;", "&") ?? "";
      return link === previous ? "" : link;
    })
    .not.toBe("");
  return link;
}

export const confirmationLink = (email: string, previous?: string) => emailLink(email, "Confirm your email", previous);
export const resetLink = (email: string, previous?: string) => emailLink(email, "Reset your password", previous);

// Opens an email link in a page and presses the button that uses it
export async function openLink(page: Page, link: string) {
  await page.goto(link);
  await page.getByRole("button", { name: /^(Confirm email|Continue|Confirm change)$/ }).click();
}

export async function setPassword(userId: string, password: string) {
  await db.$executeRaw`UPDATE auth.users SET encrypted_password = extensions.crypt(${password}, extensions.gen_salt('bf')) WHERE id = ${userId}::uuid`;
}

export async function signUp(page: Page, email: string) {
  await page.goto("/signup");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.locator("form button[type=submit]").click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
}

export async function signIn(page: Page, email: string, password = PASSWORD) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

// A confirmed account in its own browser session
export async function account(browser: Browser, name: string, email = newEmail(name)) {
  const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (error) throw error;
  register(data.user.id);
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("dialog", (dialog) => dialog.accept());
  await signIn(page, email);
  await expect(page).toHaveURL("/dashboard");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  return { email, id: data.user.id, context, page };
}

export async function createSubmission(page: Page, title: string): Promise<string> {
  await page.goto("/submissions/new");
  await page.getByLabel(/^Title/).fill(title);
  await page.getByLabel(/Property Address/).fill("1 Test Way, Nowhere, CA");
  await page.getByLabel(/Jurisdiction/).fill("Nowhere, CA");
  await page.getByLabel(/Permit Type/).selectOption("BUILDING");
  await page.getByLabel(/Project Type/).selectOption("ADU");
  await page.getByLabel(/Scope of Work/).fill("Build a detached unit with a kitchen and bathroom in the rear yard.");
  await page.locator("main form button[type=submit]").last().click();
  await page.waitForURL((url) => /^\/submissions\/(?!new)[^/]+$/.test(url.pathname));
  return new URL(page.url()).pathname.split("/").pop()!;
}

export async function upload(page: Page, file: { name: string; mimeType: string; buffer: Buffer }) {
  await page.locator("input[type=file]").setInputFiles(file);
  await page.getByRole("button", { name: /upload/i }).click();
  await expect(page.getByRole("link", { name: file.name })).toBeVisible();
}

// Runs the real worker process and returns a function that stops it gracefully.
export async function startWorker(
  env: Record<string, string> = {}
): Promise<(() => Promise<{ code: number | null; output: string }>) & { output: () => string }> {
  const guard = path.resolve("e2e-local/block-network.mjs");
  const faults = path.resolve("e2e-local/faults.mjs");
  const worker = spawn(process.execPath, ["--import", "tsx", "scripts/review-worker.ts"], {
    env: { ...process.env, ...env, NODE_OPTIONS: `--import=${guard} --import=${faults}` },
  });
  let output = "";
  worker.stdout.on("data", (chunk) => (output += chunk));
  worker.stderr.on("data", (chunk) => (output += chunk));
  const exited = new Promise<number | null>((resolve) => worker.on("exit", resolve));
  await expect.poll(() => output).toContain("starting");
  const stop = async () => {
    worker.kill("SIGTERM");
    return { code: await exited, output };
  };
  return Object.assign(stop, { output: () => output });
}
