import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { assertLocalEnvironment } from "./lib/safety/environment";

// Integration tests against the local Supabase stack. Run them with
// `npm run local:test`, which supplies the environment.
assertLocalEnvironment("the integration tests");
if (process.env.MOCK_REVIEWER !== "true" || !process.env.LOCAL_MAILPIT_URL) {
  throw new Error("Run these tests with npm run local:test.");
}

process.env.BLOCKED_HOSTS_LOG ??= path.resolve("test-results-local/blocked-hosts.log");
const guard = path.resolve("e2e-local/block-network.mjs");
const faults = path.resolve("e2e-local/faults.mjs");
process.env.FAULTS_FILE ??= path.resolve("test-results-local/faults.json");

export default defineConfig({
  testDir: "./e2e-local",
  globalSetup: "./e2e-local/global-setup.ts",
  outputDir: "./test-results-local/artifacts",
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:3000",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npx next build && npx next start -H 127.0.0.1 -p 3000",
    url: "http://localhost:3000/demo",
    timeout: 240_000,
    reuseExistingServer: false,
    env: { ...(process.env as Record<string, string>), NODE_OPTIONS: `--import=${guard} --import=${faults}` },
    stdout: "ignore",
  },
});
