import { defineConfig, devices } from "@playwright/test"

const port = Number(process.env.PLAYWRIGHT_PORT ?? 4173)
const providerPort = Number(process.env.PLAYWRIGHT_PROVIDER_PORT ?? 4174)
const base = "/__browser-tui__/"

export default defineConfig({
  testDir: "./e2e",
  testMatch: "cold-development.pw.ts",
  outputDir: "./e2e/test-results/cold-development",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: [["html", { outputFolder: "e2e/playwright-report/cold-development", open: "never" }], ["line"]],
  webServer: [
    {
      command: `bun run dev -- --host 127.0.0.1 --port ${port} --strictPort --force`,
      url: `http://127.0.0.1:${port}${base}`,
      reuseExistingServer: false,
      env: { OPENCODE_BROWSER_TUI_BASE: base },
    },
    {
      command: "bun run test:provider-server",
      url: `http://127.0.0.1:${providerPort}/health`,
      reuseExistingServer: false,
      env: { PLAYWRIGHT_PROVIDER_PORT: String(providerPort) },
    },
  ],
  use: {
    baseURL: `http://127.0.0.1:${port}${base}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], channel: process.env.PLAYWRIGHT_USE_SYSTEM_CHROME ? "chrome" : undefined },
    },
  ],
})
