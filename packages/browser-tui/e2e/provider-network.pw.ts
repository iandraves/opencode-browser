import { expect, test, type Page } from "@playwright/test"

const providerOrigin = `http://127.0.0.1:${process.env.PLAYWRIGHT_PROVIDER_PORT ?? 4174}`
const applicationOrigin = `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT ?? 4173}`

test.beforeEach(async ({ page }) => {
  await page.route("https://models.dev/api.json", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
  )
})

async function connect(page: Page, scenario: string, run: string) {
  await fetch(`${providerOrigin}/reset?run=${encodeURIComponent(run)}`, { method: "POST" })
  await page.goto("./")
  await page.getByText("OpenAI-compatible", { exact: true }).click()
  const endpoint = page.getByPlaceholder("https://example.com/v1/chat/completions", { exact: true })
  await endpoint.fill(`${providerOrigin}/v1/chat/completions?scenario=${scenario}&run=${encodeURIComponent(run)}`)
  await endpoint.press("Enter")
  const model = page.getByPlaceholder("Provider model ID", { exact: true })
  await model.fill("mock-model")
  await model.press("Enter")
  const apiKey = page.getByPlaceholder("API key", { exact: true })
  await apiKey.fill("test-key")
  await apiKey.press("Enter")
  await page.getByText("mock-model", { exact: true }).last().click()
  const prompt = page.locator("#opencode textarea").last()
  await expect(prompt).toBeVisible()
  return prompt
}

test("performs a real CORS preflight and consumes chunked SSE", async ({ page, browserName }, testInfo) => {
  const run = `cors-${browserName}-${testInfo.workerIndex}`
  const prompt = await connect(page, "text", run)
  await prompt.fill("Say CORS_OK")
  await prompt.press("Enter")
  await expect(page.getByText("CORS_OK", { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect
    .poll(() =>
      fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`)
        .then((response) => response.json() as Promise<unknown[]>)
        .then((entries) => entries.length),
    )
    .toBe(1)

  const entries = await fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
    (response) =>
      response.json() as Promise<
        { origin: string; referer: string | null; authorization: string; body: Record<string, unknown> }[]
      >,
  )
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatchObject({
    origin: applicationOrigin,
    referer: null,
    authorization: "Bearer test-key",
    body: expect.objectContaining({ model: "mock-model", stream: true }),
  })
})

test("normalizes a browser-blocked CORS response", async ({ page, browserName }, testInfo) => {
  const prompt = await connect(page, "deny", `deny-${browserName}-${testInfo.workerIndex}`)
  await prompt.fill("Trigger denied CORS")
  await prompt.press("Enter")
  await expect(page.locator("#opencode")).toContainText(
    "The configured provider did not return a browser-readable response",
    { timeout: 15_000 },
  )
})

test("preserves readable provider HTTP failures", async ({ page, browserName }, testInfo) => {
  const prompt = await connect(page, "http-error", `http-${browserName}-${testInfo.workerIndex}`)
  await prompt.fill("Trigger HTTP error")
  await prompt.press("Enter")
  await expect(page.locator("#opencode")).toContainText("Provider request failed (429)", { timeout: 15_000 })
  await expect(page.getByText("interrupt", { exact: true })).toBeHidden()
  await expect(page.locator("#opencode")).toContainText("rate limited")
})

test("rejects a non-stream provider response", async ({ page, browserName }, testInfo) => {
  const prompt = await connect(page, "wrong-content", `content-${browserName}-${testInfo.workerIndex}`)
  await prompt.fill("Trigger invalid content")
  await prompt.press("Enter")
  await expect(page.locator("#opencode")).toContainText("unsupported content type: text/html", { timeout: 15_000 })
})

test("recovers without replaying a failed assistant turn", async ({ page, browserName }, testInfo) => {
  const run = `recover-${browserName}-${testInfo.workerIndex}`
  const prompt = await connect(page, "recover", run)
  await prompt.fill("First request fails")
  await prompt.press("Enter")
  await expect(page.locator("#opencode")).toContainText("Provider request failed (429)", { timeout: 15_000 })

  await prompt.fill("Second request succeeds")
  await prompt.press("Enter")
  await expect(page.getByText("CORS_OK", { exact: true })).toBeVisible({ timeout: 15_000 })

  const entries = await fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
    (response) => response.json() as Promise<{ body: { messages?: { role?: string; content?: unknown }[] } }[]>,
  )
  expect(entries).toHaveLength(2)
  expect(entries[1]?.body.messages?.filter((message) => message.role === "assistant")).toEqual([])
  expect(
    entries[1]?.body.messages?.filter((message) => message.role === "user").map((message) => message.content),
  ).toEqual(["First request fails", "Second request succeeds"])
})

test("keeps browser prompts from being submitted while a turn is active", async ({ page, browserName }, testInfo) => {
  const prompt = await connect(page, "slow", `busy-${browserName}-${testInfo.workerIndex}`)
  await prompt.fill("Start a provider turn")
  await prompt.press("Enter")
  await expect(page.getByText("interrupt", { exact: true })).toBeVisible({ timeout: 15_000 })

  await page.keyboard.type("draft that must not be lost")
  await expect(prompt).toHaveValue("")
  await expect(page.getByText("CORS_OK", { exact: true })).toBeVisible({ timeout: 15_000 })

  await prompt.fill("draft remains available after completion")
  await expect(prompt).toHaveValue("draft remains available after completion")
})
