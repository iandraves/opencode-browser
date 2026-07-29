import { expect, test, type Page } from "@playwright/test"

const stubCatalogRefresh = (page: Page) =>
  page.route("https://models.dev/api.json", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
  )

const providerOrigin = `http://127.0.0.1:${process.env.PLAYWRIGHT_PROVIDER_PORT ?? 4174}`
const applicationOrigin = `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT ?? 4173}`
const providerRequests = (run: string) =>
  fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
    (response) =>
      response.json() as Promise<{ body: Record<string, unknown>; origin: string; referer: string | null }[]>,
  )

test("mounts the real OpenCode TUI without browser errors", async ({ page }) => {
  await stubCatalogRefresh(page)
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message))
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`${message.text()} (${message.location().url})`)
  })
  page.on("requestfailed", (request) => {
    if (request.url().startsWith(providerOrigin)) return
    errors.push(`${request.method()} ${request.url()}: ${request.failure()?.errorText}`)
  })
  page.on("response", (response) => {
    if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`)
  })

  await page.goto("./")
  await expect(page.locator("#opencode")).toBeVisible()
  await page.waitForTimeout(1_000)

  expect(errors).toEqual([])
  await expect(page.locator("#opencode")).toContainText("Connect a provider", { timeout: 15_000 })
})

test("allows only one runtime tab per origin", async ({ context, page }) => {
  await context.route("https://models.dev/api.json", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
  )
  await page.goto("./")
  await expect(page.locator("html")).toHaveAttribute("data-opencode-runtime", "ready", { timeout: 15_000 })

  const second = await context.newPage()
  await second.goto("./")
  await expect(second.locator("html")).toHaveAttribute("data-opencode-runtime", "failed", { timeout: 15_000 })

  await page.close()
  await second.reload()
  await expect(second.locator("html")).toHaveAttribute("data-opencode-runtime", "ready", { timeout: 15_000 })
})

test("connects a provider and streams a session through the worker", async ({ page, browserName }) => {
  await stubCatalogRefresh(page)
  const errors: string[] = []
  const run = `tools-${browserName}`
  await fetch(`${providerOrigin}/reset?run=${encodeURIComponent(run)}`, { method: "POST" })
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message))
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`${message.text()} (${message.location().url})`)
  })
  page.on("requestfailed", (request) => {
    if (request.url().startsWith(providerOrigin)) return
    errors.push(`${request.method()} ${request.url()}: ${request.failure()?.errorText}`)
  })
  page.on("response", (response) => {
    if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`)
  })
  await page.goto("./")
  await expect(page.locator("#opencode")).toContainText("Connect a provider", { timeout: 15_000 })
  await page.getByText("OpenAI-compatible", { exact: true }).click()

  await expect(page.locator("#opencode")).toContainText("Chat Completions URL")
  const endpoint = page.getByPlaceholder("https://example.com/v1/chat/completions", { exact: true })
  await endpoint.fill(`${providerOrigin}/v1/chat/completions?scenario=tools&run=${encodeURIComponent(run)}`)
  await endpoint.press("Enter")

  await expect(page.locator("#opencode")).toContainText("Model ID")
  const model = page.getByPlaceholder("Provider model ID", { exact: true })
  await model.fill("mock-model")
  await model.press("Enter")

  const apiKey = page.getByPlaceholder("API key", { exact: true })
  await expect(apiKey).toBeVisible()
  await apiKey.fill("test-key")
  await apiKey.press("Enter")

  const modelOption = page.getByText("mock-model", { exact: true }).last()
  await expect(modelOption).toBeVisible({ timeout: 15_000 })
  await modelOption.click()

  const prompt = page.getByPlaceholder(/Ask anything/)
  await expect(prompt).toBeVisible({ timeout: 15_000 })
  await prompt.fill("Say hello")
  await prompt.press("Enter")

  const spinner = page
    .locator(".opentui-text")
    .filter({ hasText: /^[■⬝]{8}$/ })
    .last()
  await expect(spinner).toBeVisible({ timeout: 5_000 })
  const firstFrame = await spinner.textContent()
  await expect.poll(() => spinner.textContent()).not.toBe(firstFrame)

  await expect(page.locator("#opencode")).toContainText("Created hello.txt in the browser workspace.", {
    timeout: 15_000,
  })
  await expect(page.getByText("LSP", { exact: true })).toHaveCount(0)
  await expect(page.getByText("LSPs are disabled", { exact: true })).toHaveCount(0)
  await expect(page.locator("#opencode")).toContainText("hello.txt")
  await expect(page.locator("#opencode")).toContainText("Modified Files")
  await expect.poll(async () => (await providerRequests(run)).length).toBe(2)
  const firstRequests = await providerRequests(run)
  expect(firstRequests[0]?.body.tools).toEqual(
    expect.arrayContaining([expect.objectContaining({ function: expect.objectContaining({ name: "write" }) })]),
  )
  expect(firstRequests[1]?.body.messages).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        role: "assistant",
        tool_calls: expect.arrayContaining([expect.objectContaining({ id: "call_write" })]),
      }),
      expect.objectContaining({ role: "tool", tool_call_id: "call_write" }),
    ]),
  )
  expect(firstRequests[0]).toMatchObject({ origin: applicationOrigin, referer: null })

  const nextPrompt = page.getByRole("textbox")
  await nextPrompt.fill("@hello")
  const fileSuggestion = page.getByText("hello.txt", { exact: true }).last()
  await expect(fileSuggestion).toBeVisible({ timeout: 15_000 })
  await nextPrompt.press("Enter")
  await expect(nextPrompt).toHaveValue(/@hello\.txt/)
  await nextPrompt.evaluate((element) => {
    if (element instanceof HTMLTextAreaElement) element.setSelectionRange(0, 0)
  })
  await nextPrompt.pressSequentially("Review ")
  const editorMirror = nextPrompt.locator("..").locator(".opentui-editor-mirror")
  await expect(editorMirror).toContainText("Review @hello.txt")
  const markedFile = editorMirror.locator("span").filter({ hasText: "@hello.txt" })
  await expect(markedFile).toHaveCSS("font-weight", "700")
  await page.evaluate(() => {
    const renderer = Reflect.get(globalThis, Symbol.for("opencode.browser.renderer")) as {
      currentFocusedEditor: { undo(): boolean }
    }
    renderer.currentFocusedEditor.undo()
  })
  await expect(nextPrompt).toHaveValue(/^Review@hello\.txt/)
  await page.evaluate(() => {
    const renderer = Reflect.get(globalThis, Symbol.for("opencode.browser.renderer")) as {
      currentFocusedEditor: { redo(): boolean }
    }
    renderer.currentFocusedEditor.redo()
  })
  await expect(editorMirror).toContainText("Review @hello.txt")
  await expect(markedFile).toHaveCSS("font-weight", "700")
  await nextPrompt.press("End")
  await nextPrompt.press("Enter")
  await expect.poll(async () => (await providerRequests(run)).length).toBeGreaterThanOrEqual(3)
  const thirdRequest = (await providerRequests(run))[2]
  expect(JSON.stringify(thirdRequest?.body)).toContain("Review")
  expect(JSON.stringify(thirdRequest?.body)).toContain('<file path=\\"hello.txt\\"')
  await expect(page.locator("#opencode")).toContainText("Updated hello.txt in the browser workspace.", {
    timeout: 15_000,
  })
  await expect.poll(async () => (await providerRequests(run)).length).toBe(4)
  const markdown = page.locator(".opentui-markdown").last()
  await expect(markdown).toContainText("Summary")
  await expect(markdown).toContainText("Docs (https://example.com)")
  await expect(markdown).toContainText("const answer = 42")
  await expect(markdown).not.toContainText("## Summary")
  await expect(markdown).not.toContainText("**Changed**")
  await expect(markdown.locator('.opentui-markdown-line[data-kind="heading"] span').first()).toHaveCSS(
    "font-weight",
    "700",
  )
  await expect(markdown.locator('a[href="https://example.com/"]').first()).toBeVisible()
  const codeColors = await markdown
    .locator('.opentui-markdown-line[data-kind="code"] span')
    .evaluateAll((elements) => [...new Set(elements.map((element) => getComputedStyle(element).color))])
  expect(codeColors.length).toBeGreaterThan(1)
  const scroll = await markdown.evaluate((element) => {
    const viewport = element.closest<HTMLElement>(".opentui-scrollbox")
    if (!viewport) return
    const style = getComputedStyle(document.querySelector("#opencode")!)
    const viewportRows =
      viewport.getBoundingClientRect().height / Number.parseFloat(style.getPropertyValue("--opencode-cell-height"))
    return {
      top: Number(viewport.dataset.scrollTop),
      height: Number(viewport.dataset.scrollHeight),
      viewportRows,
    }
  })
  expect(scroll).toBeDefined()
  expect(scroll!.top).toBeGreaterThanOrEqual(scroll!.height - scroll!.viewportRows - 1)
  if (process.env.OPENCODE_RICH_CAPTURE) {
    await page.screenshot({ path: process.env.OPENCODE_RICH_CAPTURE, fullPage: true })
  }
  const diff = page.locator(".opentui-diff").last()
  await expect(diff).toHaveAttribute("data-view", "unified")
  await expect(
    diff.locator('.opentui-diff-unified-row[data-type="remove"]').filter({ hasText: "hello from tool" }).first(),
  ).toBeVisible()
  await expect(
    diff.locator('.opentui-diff-unified-row[data-type="add"]').filter({ hasText: "HELLO from tool" }).first(),
  ).toBeVisible()
  await expect(diff).not.toContainText("--- a/")
  await page.setViewportSize({ width: 1800, height: 900 })
  await expect(diff).toHaveAttribute("data-view", "split")
  const removedSide = diff
    .locator('.opentui-diff-side[data-type="remove"]')
    .filter({ hasText: "hello from tool" })
    .first()
  const addedSide = diff.locator('.opentui-diff-side[data-type="add"]').filter({ hasText: "HELLO from tool" }).first()
  await expect(removedSide).toBeVisible()
  await expect(addedSide).toBeVisible()
  await expect(removedSide.locator(".opentui-diff-gutter")).toContainText("-")
  await expect(addedSide.locator(".opentui-diff-gutter")).toContainText("+")
  const backgrounds = await diff.evaluate((element) => {
    const removed = element.querySelector<HTMLElement>('.opentui-diff-side[data-type="remove"] .opentui-diff-content')
    const added = element.querySelector<HTMLElement>('.opentui-diff-side[data-type="add"] .opentui-diff-content')
    return [
      removed ? getComputedStyle(removed).backgroundColor : "",
      added ? getComputedStyle(added).backgroundColor : "",
    ]
  })
  expect(backgrounds[0]).not.toBe(backgrounds[1])
  const diffID = await diff.getAttribute("data-opentui-id")
  const contract = await page.evaluate((id) => {
    const renderer = Reflect.get(globalThis, Symbol.for("opencode.browser.renderer")) as {
      root: { findDescendantById(id: string): { diff: string; getHunkRowOffsets(): number[] } | undefined }
    }
    const node = id ? renderer.root.findDescendantById(id) : undefined
    return node ? { diff: node.diff, hunks: node.getHunkRowOffsets() } : undefined
  }, diffID)
  expect(contract?.diff).toContain("@@")
  expect(contract?.hunks).toEqual([0])
  if (process.env.OPENCODE_DIFF_CAPTURE) {
    await diff.screenshot({ path: process.env.OPENCODE_DIFF_CAPTURE })
  }
  await page.setViewportSize({ width: 800, height: 720 })
  await expect(diff).toHaveAttribute("data-view", "unified")
  await expect(
    diff.locator('.opentui-diff-unified-row[data-type="remove"]').filter({ hasText: "hello from tool" }).first(),
  ).toBeVisible()
  await expect(
    diff.locator('.opentui-diff-unified-row[data-type="add"]').filter({ hasText: "HELLO from tool" }).first(),
  ).toBeVisible()

  const sessionPrompt = page.getByRole("textbox").last()
  await sessionPrompt.fill("/diff")
  await expect(page.getByText("/diff", { exact: true }).last()).toBeVisible()
  await sessionPrompt.press("Enter")
  await expect(page.locator("#opencode")).toContainText("Diff working tree")
  await expect(page.locator("#opencode")).toContainText("hello.txt")
  await page.keyboard.press("Escape")
  await expect(sessionPrompt).toBeVisible()

  const vault = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("opencode-browser-runtime", 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const read = <T>(key: string) =>
      new Promise<T>((resolve, reject) => {
        const request = database.transaction("runtime").objectStore("runtime").get(key)
        request.onsuccess = () => resolve(request.result as T)
        request.onerror = () => reject(request.error)
      })
    const state = await read<{
      version: number
      blobStore: string
      credentials: { data: number[] }[]
      files: { path: string }[]
    }>("state")
    const key = await read<CryptoKey | undefined>("vault-key")
    database.close()
    return {
      credentialCount: state.credentials.length,
      containsPlaintext: JSON.stringify(state.credentials).includes("test-key"),
      encryptedBytes: state.credentials[0]?.data.length ?? 0,
      keyExtractable: key?.extractable,
      keyType: key?.type,
      version: state.version,
      blobStore: state.blobStore,
      containsWorkspaceContent: JSON.stringify(state.files).includes("hello from tool"),
      files: state.files.map((file) => file.path),
    }
  })
  expect(vault).toMatchObject(
    browserName === "webkit"
      ? {
          credentialCount: 0,
          containsPlaintext: false,
          containsWorkspaceContent: false,
          version: 3,
          files: ["hello.txt"],
        }
      : {
          credentialCount: 1,
          containsPlaintext: false,
          containsWorkspaceContent: false,
          keyExtractable: false,
          keyType: "secret",
          version: 3,
          files: ["hello.txt"],
        },
  )
  expect(["opfs", "indexeddb"]).toContain(vault.blobStore)
  if (browserName !== "webkit") expect(vault.encryptedBytes).toBeGreaterThan(0)

  await page.reload()
  const restoredPrompt = page.getByPlaceholder(/Ask anything/)
  await expect(restoredPrompt).toBeVisible({ timeout: 15_000 })
  await restoredPrompt.fill("@hello")
  await expect(page.getByText("hello.txt", { exact: true }).last()).toBeVisible({ timeout: 15_000 })
  expect(errors).toEqual([])
})

test("connects a standard provider with only a key and unlocks its model catalog", async ({ page, browserName }) => {
  await stubCatalogRefresh(page)
  let modelStatus = 200
  let modelPending: Promise<void> | undefined
  let finishModelRequest = () => {}
  const modelRequests: { authorization: string | null; referer: string | null }[] = []
  await page.route("https://api.openai.com/v1/models", async (route) => {
    const request = route.request()
    const headers = {
      "access-control-allow-origin": applicationOrigin,
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "accept, authorization",
      "content-type": "application/json",
    }
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers })
    modelRequests.push({
      authorization: request.headers().authorization ?? null,
      referer: request.headers().referer ?? null,
    })
    if (modelPending) await modelPending
    if (modelStatus !== 200)
      return route.fulfill({ status: modelStatus, headers, body: JSON.stringify({ error: { message: "temporary" } }) })
    await route.fulfill({
      status: 200,
      headers,
      body: JSON.stringify({
        object: "list",
        data: [
          { id: "gpt-4.1-mini", object: "model", owned_by: "openai" },
          { id: "text-embedding-3-small", object: "model", owned_by: "openai" },
        ],
      }),
    })
  })
  await page.route("https://api.anthropic.com/v1/models**", (route) => {
    const headers = {
      "access-control-allow-origin": applicationOrigin,
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "accept, x-api-key, anthropic-version, anthropic-dangerous-direct-browser-access",
      "content-type": "application/json",
    }
    return route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers })
      : route.fulfill({
          status: 200,
          headers,
          body: JSON.stringify({ data: [{ id: "claude-haiku-4-5" }], has_more: false }),
        })
  })
  await page.goto("./")
  await expect(page.locator("#opencode")).toContainText("Connect a provider", { timeout: 15_000 })
  await page.getByText("OpenAI", { exact: true }).click()

  const apiKey = page.getByPlaceholder("API key", { exact: true })
  await expect(apiKey).toBeVisible()
  await expect(page.locator("#opencode")).not.toContainText("OpenAI model ID")
  await apiKey.fill("standard-test-key")
  await apiKey.press("Enter")

  await expect(page.getByText("GPT-4.1 mini", { exact: true }).last()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText("GPT-5.6", { exact: true })).toHaveCount(0)
  await expect(page.getByText("text-embedding-3-small", { exact: true })).toHaveCount(0)
  expect(modelRequests).toEqual([{ authorization: "Bearer standard-test-key", referer: null }])

  const persisted = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("opencode-browser-runtime", 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const read = <T>(key: string) =>
      new Promise<T>((resolve, reject) => {
        const request = database.transaction("runtime").objectStore("runtime").get(key)
        request.onsuccess = () => resolve(request.result as T)
        request.onerror = () => reject(request.error)
      })
    const state = await read<{
      credentials: { providerID: string; iv: number[]; data: number[] }[]
      modelDefaults: { providerID: string; modelID: string }[]
      selectedModel?: { providerID: string; modelID: string }
    }>("state")
    const key = await read<CryptoKey | undefined>("vault-key")
    const encrypted = state.credentials.find((credential) => credential.providerID === "openai")
    const credential = await (async () => {
      if (!key || !encrypted) return
      const data = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: new Uint8Array(encrypted.iv),
          additionalData: new TextEncoder().encode("opencode-browser-credential:openai:v1"),
        },
        key,
        new Uint8Array(encrypted.data),
      )
      return JSON.parse(new TextDecoder().decode(data)) as unknown
    })()
    database.close()
    return {
      credential,
      modelDefaults: state.modelDefaults,
      selectedModel: state.selectedModel,
    }
  })
  expect(persisted).toEqual({
    credential: browserName === "webkit" ? undefined : { key: "standard-test-key", metadata: {} },
    modelDefaults: [{ providerID: "openai", modelID: "gpt-4.1-mini" }],
    selectedModel: { providerID: "openai", modelID: "gpt-4.1-mini" },
  })
  if (browserName === "webkit") return

  await page.getByText("GPT-4.1 mini", { exact: true }).last().click()
  await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("opencode-browser-runtime", 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const read = <T>(key: string) =>
      new Promise<T>((resolve, reject) => {
        const request = database.transaction("runtime").objectStore("runtime").get(key)
        request.onsuccess = () => resolve(request.result as T)
        request.onerror = () => reject(request.error)
      })
    const state = await read<{
      credentials: { providerID: string; iv: number[]; data: number[] }[]
      modelDefaults: { providerID: string; modelID: string }[]
    }>("state")
    const key = await read<CryptoKey>("vault-key")
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: new TextEncoder().encode("opencode-browser-credential:anthropic:v1"),
      },
      key,
      new TextEncoder().encode(JSON.stringify({ key: "anthropic-test-key", metadata: {} })),
    )
    state.credentials.push({ providerID: "anthropic", iv: [...iv], data: [...new Uint8Array(data)] })
    state.modelDefaults.push({ providerID: "anthropic", modelID: "claude-sonnet-5" })
    await new Promise<void>((resolve, reject) => {
      const request = database.transaction("runtime", "readwrite").objectStore("runtime").put(state, "state")
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
    })
    database.close()
  })
  modelStatus = 503
  modelPending = new Promise<void>((resolve) => {
    finishModelRequest = resolve
  })
  const startupStarted = Date.now()
  await page.reload()
  await expect(page.locator("html")).toHaveAttribute("data-opencode-runtime", "ready", { timeout: 5_000 })
  const startupPrompt = page.getByPlaceholder(/Ask anything/)
  await expect(startupPrompt).toBeVisible({ timeout: 5_000 })
  await startupPrompt.fill("/models")
  await expect(page.getByText("/models", { exact: true }).last()).toBeVisible()
  await startupPrompt.press("Enter")
  await expect(page.getByText("Claude Haiku 4.5 (latest)", { exact: true }).last()).toBeVisible({ timeout: 5_000 })
  expect(Date.now() - startupStarted).toBeLessThan(8_000)
  await page.keyboard.press("Escape")
  await expect(page.locator("#opencode")).toContainText("No provider selected")
  finishModelRequest()
  modelPending = undefined
  await page.waitForTimeout(100)
  const stateAfterFailure = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("opencode-browser-runtime", 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const state = await new Promise<{
      modelDefaults: { providerID: string; modelID: string }[]
      selectedModel?: { providerID: string; modelID: string }
    }>((resolve, reject) => {
      const request = database.transaction("runtime").objectStore("runtime").get("state")
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    database.close()
    return state
  })
  expect(stateAfterFailure.selectedModel).toEqual({ providerID: "openai", modelID: "gpt-4.1-mini" })
  expect(stateAfterFailure.modelDefaults.find((item) => item.providerID === "anthropic")).toEqual({
    providerID: "anthropic",
    modelID: "claude-haiku-4-5",
  })

  modelStatus = 200
  await page.reload()
  await expect(page.getByPlaceholder(/Ask anything/)).toBeVisible({ timeout: 15_000 })
  await expect(page.locator("#opencode")).toContainText("GPT-4.1 mini")
})

test("does not store a standard credential when its model list cannot be verified", async ({ page }) => {
  await stubCatalogRefresh(page)
  await page.route("https://api.openai.com/v1/models", (route) => {
    const headers = {
      "access-control-allow-origin": applicationOrigin,
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "accept, authorization",
      "content-type": "application/json",
    }
    return route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers })
      : route.fulfill({ status: 401, headers, body: JSON.stringify({ error: { message: "invalid key" } }) })
  })
  await page.goto("./")
  await page.getByText("OpenAI", { exact: true }).click()
  const apiKey = page.getByPlaceholder("API key", { exact: true })
  await apiKey.fill("invalid-key")
  await apiKey.press("Enter")

  await expect(page.locator("#opencode")).toContainText("OpenAI model verification failed (401)", { timeout: 15_000 })
  const credentials = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("opencode-browser-runtime", 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const state = await new Promise<{ credentials: { providerID: string }[] }>((resolve, reject) => {
      const request = database.transaction("runtime").objectStore("runtime").get("state")
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    database.close()
    return state.credentials
  })
  expect(credentials).toEqual([])
})

test("submits a standard credential once while model verification is pending", async ({ page }) => {
  await stubCatalogRefresh(page)
  let modelRequests = 0
  let finishVerification = () => {}
  const verificationPending = new Promise<void>((resolve) => {
    finishVerification = resolve
  })
  await page.route("https://api.openai.com/v1/models", async (route) => {
    const headers = {
      "access-control-allow-origin": applicationOrigin,
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "accept, authorization",
      "content-type": "application/json",
    }
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers })
    modelRequests += 1
    await verificationPending
    return route.fulfill({
      status: 200,
      headers,
      body: JSON.stringify({ data: [{ id: "gpt-4.1-mini" }] }),
    })
  })
  await page.goto("./")
  await page.getByText("OpenAI", { exact: true }).click()
  const apiKey = page.getByPlaceholder("API key", { exact: true })
  await apiKey.fill("standard-test-key")
  await apiKey.press("Enter")

  await expect(page.getByText("Verifying credential...", { exact: true })).toBeVisible()
  await expect(apiKey).toBeDisabled()
  await page.keyboard.press("Enter")
  await page.keyboard.press("Enter")
  await expect.poll(() => modelRequests).toBe(1)

  finishVerification()
  await expect(page.getByText("GPT-4.1 mini", { exact: true }).last()).toBeVisible({ timeout: 15_000 })
})

test("cancels standard credential verification when its dialog is dismissed", async ({ page }) => {
  await stubCatalogRefresh(page)
  let finishVerification = () => {}
  const verificationPending = new Promise<void>((resolve) => {
    finishVerification = resolve
  })
  await page.route("https://api.openai.com/v1/models", async (route) => {
    const headers = {
      "access-control-allow-origin": applicationOrigin,
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "accept, authorization",
      "content-type": "application/json",
    }
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers })
    await verificationPending
    await route
      .fulfill({ status: 200, headers, body: JSON.stringify({ data: [{ id: "gpt-4.1-mini" }] }) })
      .catch(() => undefined)
  })
  await page.goto("./")
  await page.getByText("OpenAI", { exact: true }).click()
  const apiKey = page.getByPlaceholder("API key", { exact: true })
  await apiKey.fill("standard-test-key")
  await apiKey.press("Enter")
  await expect(apiKey).toBeDisabled()

  await page.keyboard.press("Escape")
  await expect(apiKey).toBeHidden()
  finishVerification()
  await page.waitForTimeout(100)
  await expect(page.getByText("GPT-4.1 mini", { exact: true })).toHaveCount(0)

  const credentials = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("opencode-browser-runtime", 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const state = await new Promise<{ credentials: { providerID: string }[] }>((resolve, reject) => {
      const request = database.transaction("runtime").objectStore("runtime").get("state")
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    database.close()
    return state.credentials
  })
  expect(credentials).toEqual([])
})
