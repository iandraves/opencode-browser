import { expect, test, type Page } from "@playwright/test"

const providerOrigin = `http://127.0.0.1:${process.env.PLAYWRIGHT_PROVIDER_PORT ?? 4174}`

test.beforeEach(async ({ page }) => {
  await page.route("https://models.dev/api.json", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
  )
})

test("adds fresh exact browser-host time to every user request", async ({ page, browserName }, testInfo) => {
  const run = `host-time-${browserName}-${testInfo.workerIndex}`
  const prompt = await connect(page, run)

  const firstBefore = await page.evaluate(() => Date.now())
  await prompt.fill("Create the first file")
  await prompt.press("Enter")
  await expect(page.getByText("Created hello.txt in the browser workspace.", { exact: true })).toBeVisible({
    timeout: 15_000,
  })
  const firstAfter = await page.evaluate(() => Date.now())
  const first = await requests(run)
  expect(first).toHaveLength(2)
  const firstSystems = first.map(systemMessage)
  expect(hostTimeBlock(firstSystems[0] ?? "")).toBe(hostTimeBlock(firstSystems[1] ?? ""))
  const firstTime = assertHostTime(firstSystems[0] ?? "", firstBefore, firstAfter)

  await page.waitForTimeout(20)
  const secondBefore = await page.evaluate(() => Date.now())
  const nextPrompt = page.getByRole("textbox").last()
  await nextPrompt.fill("Update the file")
  await nextPrompt.press("Enter")
  await expect(page.locator("#opencode")).toContainText("Updated hello.txt in the browser workspace.", {
    timeout: 15_000,
  })
  const secondAfter = await page.evaluate(() => Date.now())
  const second = await requests(run)
  expect(second).toHaveLength(4)
  const secondSystems = second.slice(2).map(systemMessage)
  expect(hostTimeBlock(secondSystems[0] ?? "")).toBe(hostTimeBlock(secondSystems[1] ?? ""))
  const secondTime = assertHostTime(secondSystems[0] ?? "", secondBefore, secondAfter)
  expect(secondTime).toBeGreaterThan(firstTime)
})

async function connect(page: Page, run: string) {
  await fetch(`${providerOrigin}/reset?run=${encodeURIComponent(run)}`, { method: "POST" })
  await page.goto("./")
  await page.getByText("OpenAI-compatible", { exact: true }).click()
  const endpoint = page.getByPlaceholder("https://example.com/v1/chat/completions", { exact: true })
  await endpoint.fill(`${providerOrigin}/v1/chat/completions?scenario=tools&run=${encodeURIComponent(run)}`)
  await endpoint.press("Enter")
  const model = page.getByPlaceholder("Provider model ID", { exact: true })
  await model.fill("mock-model")
  await model.press("Enter")
  const key = page.getByPlaceholder("API key", { exact: true })
  await key.fill("test-key")
  await key.press("Enter")
  await page.getByText("mock-model", { exact: true }).last().click()
  const prompt = page.getByPlaceholder(/Ask anything/)
  await expect(prompt).toBeVisible({ timeout: 15_000 })
  return prompt
}

function requests(run: string) {
  return fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
    (response) => response.json() as Promise<{ body: { messages?: { role?: string; content?: string }[] } }[]>,
  )
}

function systemMessage(request: { body: { messages?: { role?: string; content?: string }[] } }) {
  return request.body.messages?.find((message) => message.role === "system")?.content ?? ""
}

function assertHostTime(system: string, before: number, after: number) {
  expect(system).toContain("Current date and time from the user's browser host at the start of this request:")
  expect(system).toMatch(/^IANA time zone: [A-Za-z0-9_+/-]+$/m)
  const local = /^Local: (.+)$/m.exec(system)?.[1]
  const offset = /^UTC offset: ([+-]\d{2}:\d{2})$/m.exec(system)?.[1]
  const utc = /^UTC instant: (.+)$/m.exec(system)?.[1]
  expect(local).toBeDefined()
  expect(offset).toBeDefined()
  expect(utc).toBeDefined()
  expect(local!.endsWith(offset!)).toBe(true)
  const instant = Date.parse(utc!)
  expect(Date.parse(local!)).toBe(instant)
  expect(instant).toBeGreaterThanOrEqual(before)
  expect(instant).toBeLessThanOrEqual(after)
  return instant
}

function hostTimeBlock(system: string) {
  return /Current date and time from the user's browser host[\s\S]*?^UTC instant: .+$/m.exec(system)?.[0]
}
