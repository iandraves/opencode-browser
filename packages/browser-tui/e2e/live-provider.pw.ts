import { expect, test } from "@playwright/test"

test.skip(!process.env.OPENCODE_LIVE_PROVIDER_CANARY, "requires an explicit live-provider canary run")

test("exercises the live OpenAI browser transport", async ({ page }) => {
  const valid = process.env.OPENCODE_LIVE_PROVIDER_VALID === "1"
  const key = valid ? process.env.OPENAI_API_KEY : "sk-invalid-opencode-browser-cors-canary"
  if (!key) throw new Error("OPENAI_API_KEY is required for a valid live-provider canary")
  const diagnostics: string[] = []
  page.on("console", (message) => diagnostics.push(`console:${message.type()}:${message.text()}`))
  page.on("requestfailed", (request) =>
    diagnostics.push(`request:${request.method()}:${request.url()}:${request.failure()?.errorText}`),
  )
  page.on("response", (response) => diagnostics.push(`response:${response.status()}:${response.url()}`))
  await page.route("https://models.dev/api.json", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
  )
  await page.goto("./")
  await page.getByText("OpenAI", { exact: true }).click()

  const apiKey = page.getByPlaceholder("API key", { exact: true })
  await apiKey.fill(key)
  await apiKey.press("Enter")

  if (!valid) {
    await expect(page.locator("#opencode")).toContainText(
      /OpenAI did not return a browser-readable model list|OpenAI model verification failed \(401\)/,
      { timeout: 15_000 },
    )
    await expect(page.getByText("Load failed", { exact: true })).toHaveCount(0)
    console.log(diagnostics.join("\n"))
    return
  }

  const search = page.getByPlaceholder("Search")
  await expect(search).toBeVisible({ timeout: 15_000 })
  await search.fill("GPT-4.1 mini")
  await page.getByText("GPT-4.1 mini", { exact: true }).last().click()

  const prompt = page.getByPlaceholder(/Ask anything/)
  await prompt.fill(
    valid
      ? "Reply only with the four digits formed by seven, three, one, and nine, in that order. Do not call tools."
      : "CORS canary",
  )
  await prompt.press("Enter")
  await expect(page.getByText("7319", { exact: true })).toBeVisible({ timeout: 30_000 })
})
