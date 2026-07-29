import { expect, test, type Page } from "@playwright/test"

const providerOrigin = `http://127.0.0.1:${process.env.PLAYWRIGHT_PROVIDER_PORT ?? 4174}`
const applicationOrigin = `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT ?? 4173}`
const providerRequests = (run: string) =>
  fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
    (response) =>
      response.json() as Promise<
        { body: { tools?: { function?: { name?: string } }[]; messages?: { role?: string; content?: string }[] } }[]
      >,
  )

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
  const prompt = page.getByPlaceholder(/Ask anything/)
  const search = page.getByPlaceholder("Search", { exact: true })
  await expect
    .poll(
      async () =>
        (await search.isVisible()) ||
        (await prompt.evaluate((element) => document.activeElement === element).catch(() => false)),
    )
    .toBe(true)
  if (await search.isVisible()) {
    await search.fill("mock-model")
    await search.press("Enter")
  }
  await expect(prompt).toBeFocused()
  return page.locator("#opencode textarea").last()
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

test("runs workspace tools through the confined JavaScript worker", async ({ page, browserName }, testInfo) => {
  const run = `execute-${browserName}-${testInfo.workerIndex}`
  const prompt = await connect(page, "execute", run)
  await prompt.fill("Use confined execution")
  await prompt.press("Enter")
  await expect(page.getByText("Confined execution complete.", { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(page.locator("#opencode")).toContainText("Modified Files")
  await expect(page.locator("#opencode")).toContainText("answer.txt")
  await expect(page.locator("#opencode")).toContainText("second.txt")

  const entries = await fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
    (response) =>
      response.json() as Promise<
        { body: { tools?: { function?: { name?: string } }[]; messages?: { role?: string; content?: string }[] } }[]
      >,
  )
  expect(entries).toHaveLength(2)
  expect(entries[0]?.body.tools).toEqual(
    expect.arrayContaining([expect.objectContaining({ function: expect.objectContaining({ name: "execute" }) })]),
  )
  const output = entries[1]?.body.messages?.find((message) => message.role === "tool")?.content ?? ""
  expect(output).toContain('"answer": 42')
  expect(output).toContain('"fetch": "undefined"')
  expect(output).toContain('"indexedDB": "undefined"')
  expect(output).toContain('"self": "undefined"')
  expect(output).toContain("1: 42")
})

test("runs MicroPython over a fresh read-only workspace snapshot", async ({ page, browserName }, testInfo) => {
  const micropythonRequests: string[] = []
  page.on("request", (request) => {
    if (/(?:^|\/)micropython(?:[-.]).*\.wasm(?:$|\?)/.test(new URL(request.url()).pathname))
      micropythonRequests.push(request.url())
  })
  const run = `python-${browserName}-${testInfo.workerIndex}`
  const prompt = await connect(page, "python", run)
  await prompt.fill("Use isolated Python")
  await prompt.press("Enter")
  await expect(page.getByText("MicroPython execution complete.", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.locator("#opencode")).toContainText("python-input.txt")

  expect(micropythonRequests).toHaveLength(1)
  expect(new URL(micropythonRequests[0]!).origin).toBe(applicationOrigin)
  const entries = await fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
    (response) =>
      response.json() as Promise<
        {
          body: {
            tools?: { function?: { name?: string; parameters?: Record<string, unknown> } }[]
            messages?: { role?: string; content?: string }[]
          }
        }[]
      >,
  )
  expect(entries).toHaveLength(4)
  expect(entries[0]?.body.tools).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        function: expect.objectContaining({
          name: "python",
          parameters: expect.objectContaining({
            properties: expect.objectContaining({ code: expect.objectContaining({ maxLength: 65_536 }) }),
          }),
        }),
      }),
    ]),
  )
  const pythonOutput = entries[2]?.body.messages?.findLast((message) => message.role === "tool")?.content ?? ""
  expect(pythonOutput).toBe("workspace snowman: \u2603\nOSError 30\njs blocked\nsocket blocked\npython complete")
  const readOutput = entries[3]?.body.messages?.findLast((message) => message.role === "tool")?.content ?? ""
  expect(readOutput).toBe("1: workspace snowman: \u2603\n2: ")
})

test("searches the workspace through nested ripgrep WASI", async ({ page, browserName }, testInfo) => {
  const run = `ripgrep-${browserName}-${testInfo.workerIndex}`
  const prompt = await connect(page, "ripgrep", run)
  await prompt.fill("Search with a regular expression")
  await prompt.press("Enter")
  await expect(page.getByText("Ripgrep execution complete.", { exact: true })).toBeVisible({ timeout: 30_000 })

  const entries = await fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
    (response) => response.json() as Promise<{ body: { messages?: { role?: string; content?: string }[] } }[]>,
  )
  expect(entries).toHaveLength(3)
  const output = entries[2]?.body.messages?.findLast((message) => message.role === "tool")?.content ?? ""
  expect(output).toContain("src/search.ts:1: const needle = 1")
  expect(output).toContain("src/search.ts:2: const needful = 2")
})

test("searches the live web through the fixed bounded transport", async ({ page, browserName }, testInfo) => {
  const searches: { body: Record<string, unknown>; referer: string | null }[] = []
  const micropythonRequests: string[] = []
  page.on("request", (request) => {
    if (/(?:^|\/)micropython(?:[-.]).*\.wasm(?:$|\?)/.test(new URL(request.url()).pathname))
      micropythonRequests.push(request.url())
  })
  await page.route("https://mcp.exa.ai/mcp", async (route) => {
    const request = route.request()
    const headers = {
      "access-control-allow-origin": applicationOrigin,
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "accept, content-type",
      "content-type": "text/event-stream",
    }
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers })
    searches.push({ body: JSON.parse(request.postData() ?? "{}"), referer: request.headers().referer ?? null })
    await route.fulfill({
      status: 200,
      headers,
      body: `event: message\ndata: ${JSON.stringify({
        result: {
          content: [
            {
              type: "text",
              text: "Browser standards result\nSource: https://example.com/browser-standards",
            },
          ],
        },
      })}\n\n`,
    })
  })

  const run = `websearch-${browserName}-${testInfo.workerIndex}`
  const prompt = await connect(page, "websearch", run)
  await prompt.fill("Search the live web")
  await prompt.press("Enter")
  await expect(page.getByText("Web search execution complete.", { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText("Permission required", { exact: true })).toHaveCount(0)

  expect(searches).toHaveLength(1)
  expect(searches[0]).toMatchObject({
    referer: null,
    body: {
      method: "tools/call",
      params: {
        name: "web_search_exa",
        arguments: { query: "current browser standards", numResults: 2, contextMaxCharacters: 32_000 },
      },
    },
  })
  const entries = await fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
    (response) =>
      response.json() as Promise<
        { body: { tools?: { function?: { name?: string } }[]; messages?: { role?: string; content?: string }[] } }[]
      >,
  )
  expect(entries).toHaveLength(2)
  expect(entries[0]?.body.tools).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ function: expect.objectContaining({ name: "websearch" }) }),
      expect.objectContaining({ function: expect.objectContaining({ name: "python" }) }),
    ]),
  )
  expect(entries[1]?.body.tools?.map((tool) => tool.function?.name).toSorted()).toEqual([
    "glob",
    "grep",
    "list",
    "read",
  ])
  const outputs =
    entries[1]?.body.messages?.filter((message) => message.role === "tool").map((message) => message.content) ?? []
  expect(outputs.some((output) => output?.includes("untrusted external content"))).toBe(true)
  expect(outputs.some((output) => output?.includes("https://example.com/browser-standards"))).toBe(true)
  expect(outputs.some((output) => output?.includes("Browser tool is not enabled for this turn: python"))).toBe(true)
  expect(micropythonRequests).toHaveLength(0)

  await prompt.fill("Continue without another search")
  await prompt.press("Enter")
  await expect.poll(async () => (await providerRequests(run)).length).toBe(3)
  const continued = await providerRequests(run)
  expect(continued[2]?.body.tools?.map((tool) => tool.function?.name)).toEqual(
    expect.arrayContaining(["websearch", "python", "write"]),
  )
  const continuedContext = continued[2]?.body.messages?.map((message) => message.content).join("\n") ?? ""
  expect(continuedContext).toContain("Prior web-assisted response omitted from later model context")
  expect(continuedContext).not.toContain("Browser standards result")
  expect(continuedContext).not.toContain("https://example.com/browser-standards")
})

test("terminates Python that exceeds the execution budget", async ({ page, browserName }, testInfo) => {
  const run = `python-timeout-${browserName}-${testInfo.workerIndex}`
  const prompt = await connect(page, "python-timeout", run)
  await prompt.fill("Trigger bounded Python")
  await prompt.press("Enter")
  await expect(page.getByText("Python timeout received.", { exact: true })).toBeVisible({ timeout: 30_000 })

  const entries = await fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
    (response) => response.json() as Promise<{ body: { messages?: { role?: string; content?: string }[] } }[]>,
  )
  expect(entries).toHaveLength(2)
  const output = entries[1]?.body.messages?.find((message) => message.role === "tool")?.content ?? ""
  expect(output).toContain("Python execution exceeded the 4 second browser limit")
})

test("bounds Python output at a valid UTF-8 boundary", async ({ page, browserName }, testInfo) => {
  const run = `python-output-${browserName}-${testInfo.workerIndex}`
  const prompt = await connect(page, "python-output-limit", run)
  await prompt.fill("Trigger bounded Python output")
  await prompt.press("Enter")
  await expect(page.getByText("Python output limit received.", { exact: true })).toBeVisible({ timeout: 30_000 })

  const entries = await fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
    (response) => response.json() as Promise<{ body: { messages?: { role?: string; content?: string }[] } }[]>,
  )
  expect(entries).toHaveLength(2)
  const output = entries[1]?.body.messages?.find((message) => message.role === "tool")?.content ?? ""
  expect(output).toContain("Python output exceeded the 64 KiB browser limit")
  expect(output).not.toContain("not valid UTF-8")
})

test("cancels the Python worker with the provider turn", async ({ page, browserName }, testInfo) => {
  const run = `python-cancel-${browserName}-${testInfo.workerIndex}`
  const prompt = await connect(page, "python-cancel", run)
  await prompt.fill("Start cancellable Python")
  await prompt.press("Enter")
  await expect(page.getByText("python", { exact: true }).last()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText("interrupt", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByText("again to interrupt", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByText("interrupt", { exact: true })).toBeHidden({ timeout: 10_000 })
  await page.waitForTimeout(500)
  expect(
    await fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
      (response) => response.json() as Promise<unknown[]>,
    ),
  ).toHaveLength(1)

  await prompt.fill("Continue after cancellation")
  await prompt.press("Enter")
  await expect(page.getByText("Recovered after Python cancellation.", { exact: true })).toBeVisible({ timeout: 20_000 })
  const entries = await fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
    (response) => response.json() as Promise<{ body: { messages?: { role?: string }[] } }[]>,
  )
  expect(entries).toHaveLength(2)
  expect(entries[1]?.body.messages?.some((message) => message.role === "tool")).toBe(false)
})

test("terminates JavaScript that exceeds the execution budget", async ({ page, browserName }, testInfo) => {
  const run = `execute-timeout-${browserName}-${testInfo.workerIndex}`
  const prompt = await connect(page, "execute-timeout", run)
  await prompt.fill("Trigger bounded execution")
  await prompt.press("Enter")
  await expect(page.getByText("Execution timeout received.", { exact: true })).toBeVisible({ timeout: 20_000 })

  const entries = await fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
    (response) => response.json() as Promise<{ body: { messages?: { role?: string; content?: string }[] } }[]>,
  )
  expect(entries).toHaveLength(2)
  const output = entries[1]?.body.messages?.find((message) => message.role === "tool")?.content ?? ""
  expect(output).toMatch(/Execution timed out after 3000ms|exceeded the 4 second browser limit/)
})

test("cancels the JavaScript worker with the provider turn", async ({ page, browserName }, testInfo) => {
  const run = `execute-cancel-${browserName}-${testInfo.workerIndex}`
  const prompt = await connect(page, "execute-cancel", run)
  await prompt.fill("Start cancellable execution")
  await prompt.press("Enter")
  await expect(page.locator("#opencode")).toContainText("execute", { timeout: 15_000 })
  await expect(page.locator("#opencode")).toContainText("Modified Files", { timeout: 15_000 })
  await expect(page.locator("#opencode")).toContainText("cancelled-write.txt")
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open("opencode-browser-runtime", 1)
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        const state = await new Promise<{
          messages: { parts: { type: string; tool?: string; state?: { status?: string; metadata?: unknown } }[] }[]
        }>((resolve, reject) => {
          const request = database.transaction("runtime").objectStore("runtime").get("state")
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        database.close()
        return state.messages
          .flatMap((message) => message.parts)
          .find((part) => part.type === "tool" && part.tool === "execute")?.state
      }),
    )
    .toMatchObject({
      status: "running",
      metadata: {
        toolCalls: [
          {
            tool: "write",
            status: "completed",
            input: { filePath: "cancelled-write.txt" },
          },
        ],
      },
    })
  await expect(page.getByText("interrupt", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByText("again to interrupt", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByText("interrupt", { exact: true })).toBeHidden({ timeout: 10_000 })
  await page.waitForTimeout(500)
  const cancelled = await fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
    (response) => response.json() as Promise<unknown[]>,
  )
  expect(cancelled).toHaveLength(1)

  await prompt.fill("Continue after cancellation")
  await prompt.press("Enter")
  await expect(page.getByText("Recovered after execution cancellation.", { exact: true })).toBeVisible({
    timeout: 15_000,
  })
  const entries = await fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
    (response) => response.json() as Promise<{ body: { messages?: { role?: string }[] } }[]>,
  )
  expect(entries).toHaveLength(2)
  expect(entries[1]?.body.messages?.some((message) => message.role === "tool")).toBe(false)
  expect(JSON.stringify(entries[1]?.body)).toContain("cancelled-write.txt")
})
