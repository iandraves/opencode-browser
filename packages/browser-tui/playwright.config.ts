import { defineConfig, devices } from "@playwright/test"

const port = Number(process.env.PLAYWRIGHT_PORT ?? 4173)
const providerPort = Number(process.env.PLAYWRIGHT_PROVIDER_PORT ?? 4174)
const base = "/__browser-tui__/"
const development = Boolean(process.env.PLAYWRIGHT_DEV)
const wasiSmoke = Boolean(process.env.PLAYWRIGHT_WASI_SMOKE)

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.pw.ts",
  testIgnore: ["**/cold-development.pw.ts", ...(wasiSmoke ? [] : ["**/wasi.pw.ts"])],
  outputDir: "./e2e/test-results",
  snapshotPathTemplate: "{testDir}/{testFilePath}-snapshots/{arg}-{projectName}{ext}",
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: [["html", { outputFolder: "e2e/playwright-report", open: "never" }], ["line"]],
  webServer: [
    {
      command: development
        ? `bun run dev -- --host 127.0.0.1 --port ${port} --strictPort --force`
        : `bun run build && bun run preview -- --host 127.0.0.1 --port ${port} --strictPort`,
      url: `http://127.0.0.1:${port}${base}`,
      reuseExistingServer: false,
      env: {
        OPENCODE_BROWSER_TUI_BASE: base,
        ...(wasiSmoke ? { VITE_OPENCODE_WASI_SMOKE_TEST: "1" } : {}),
      },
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
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], channel: process.env.PLAYWRIGHT_USE_SYSTEM_CHROME ? "chrome" : undefined },
    },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
})
