import { expect, test } from "@playwright/test"

const providerOrigin = `http://127.0.0.1:${process.env.PLAYWRIGHT_PROVIDER_PORT ?? 4174}`
const documentKey = "opencode-cold-development-documents"

for (const scenario of [
  { id: "execute", prompt: "Use confined execution", complete: "Confined execution complete." },
  { id: "python", prompt: "Use isolated Python", complete: "MicroPython execution complete." },
]) {
  test(`cold ${scenario.id} does not reload the development page`, async ({ page }, testInfo) => {
    await page.route("https://models.dev/api.json", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
    )
    await page.addInitScript((key) => {
      if (window !== window.top) return
      const documents = JSON.parse(sessionStorage.getItem(key) ?? "[]") as Array<{
        url: string
        timeOrigin: number
      }>
      documents.push({ url: location.href, timeOrigin: performance.timeOrigin })
      sessionStorage.setItem(key, JSON.stringify(documents))
    }, documentKey)

    const navigations: string[] = []
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) navigations.push(frame.url())
    })

    const run = `cold-${scenario.id}-${testInfo.workerIndex}`
    await fetch(`${providerOrigin}/reset?run=${encodeURIComponent(run)}`, { method: "POST" })
    await page.goto("./")
    const initialTimeOrigin = await page.evaluate(() => performance.timeOrigin)

    await page.getByText("OpenAI-compatible", { exact: true }).click()
    const endpoint = page.getByPlaceholder("https://example.com/v1/chat/completions", { exact: true })
    await endpoint.fill(`${providerOrigin}/v1/chat/completions?scenario=${scenario.id}&run=${encodeURIComponent(run)}`)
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
    await prompt.fill(scenario.prompt)
    await prompt.press("Enter")
    await expect(page.getByText(scenario.complete, { exact: true })).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(500)

    const finalTimeOrigin = await page.evaluate(() => performance.timeOrigin)
    const documents = await page.evaluate(
      (key) =>
        JSON.parse(sessionStorage.getItem(key) ?? "[]") as Array<{
          url: string
          timeOrigin: number
        }>,
      documentKey,
    )
    expect(navigations, `main-frame navigations: ${JSON.stringify(navigations)}`).toHaveLength(1)
    expect(documents, `document time origins: ${JSON.stringify(documents)}`).toHaveLength(1)
    expect(finalTimeOrigin).toBe(initialTimeOrigin)
    expect(documents[0]?.timeOrigin).toBe(initialTimeOrigin)
  })
}
