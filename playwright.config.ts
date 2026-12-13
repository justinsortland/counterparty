import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;

// Placeholder values only. They point at closed local ports and override anything
// in .env, so these tests can't reach a real database, Supabase project, or
// Anthropic account.
const env = {
  DATABASE_URL: "postgresql://e2e:e2e@127.0.0.1:1/e2e",
  DIRECT_URL: "postgresql://e2e:e2e@127.0.0.1:1/e2e",
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:2",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "e2e-placeholder",
  SUPABASE_SERVICE_ROLE_KEY: "",
  ANTHROPIC_API_KEY: "",
  NEXT_TELEMETRY_DISABLED: "1",
};

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"], viewport: { width: 375, height: 812 } } },
  ],
  webServer: {
    command: `npm run build && npm start -- -p ${PORT}`,
    url: `http://localhost:${PORT}/demo`,
    timeout: 180_000,
    reuseExistingServer: false,
    env,
  },
});
