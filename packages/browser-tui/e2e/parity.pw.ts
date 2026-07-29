import { expect, test, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"

test.beforeEach(async ({ page }) => {
  await page.route("https://models.dev/api.json", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
  )
})

async function dismissProviderDialog(page: Page) {
  const search = page.getByPlaceholder("Search")
  await expect(search).toBeVisible({ timeout: 15_000 })
  await page.keyboard.press("Escape")
  await expect(search).toBeHidden()
}

async function cellSize(page: Page) {
  return page.locator("#opencode").evaluate((element) => {
    const style = getComputedStyle(element)
    return {
      width: Number.parseFloat(style.getPropertyValue("--opencode-cell-width")),
      height: Number.parseFloat(style.getPropertyValue("--opencode-cell-height")),
    }
  })
}

test("renders native home composition on the terminal cell grid", async ({ page }) => {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message))
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text())
  })

  await page.goto("./")
  await dismissProviderDialog(page)

  const prompt = page.getByPlaceholder(/Ask anything/)
  await expect(prompt).toBeVisible()
  await expect(page.locator("#opencode")).toContainText("1.18.5-browser")
  await expect(page.locator("#opencode")).toContainText("Run /connect to add an AI provider and start coding")

  const cell = await cellSize(page)
  const wrapped = await page.locator(".opentui-text").evaluateAll(
    (elements, height) =>
      elements
        .filter((element) =>
          ["No provider selected", "Connect a provider", "1.18.5-browser"].includes(element.textContent ?? ""),
        )
        .filter((element) => element.scrollHeight > height + 1)
        .map((element) => element.textContent),
    cell.height,
  )
  expect(wrapped).toEqual([])
  const root = (await page.locator("#opencode").boundingBox())!
  const input = (await prompt.boundingBox())!
  expect(input.x).toBeGreaterThan(root.x + cell.width)
  expect(input.x + input.width).toBeLessThan(root.x + root.width - cell.width)
  expect(input.y).toBeGreaterThan(root.y + root.height / 3)
  expect(input.y).toBeLessThan(root.y + (root.height * 3) / 4)

  const terminalArt = await page.evaluate(() => {
    const style = getComputedStyle(document.querySelector("#opencode")!)
    const cell = {
      width: Number.parseFloat(style.getPropertyValue("--opencode-cell-width")),
      height: Number.parseFloat(style.getPropertyValue("--opencode-cell-height")),
    }
    const logo = document.querySelector<HTMLElement>('[data-opentui-id="opencode-logo"]')!
    const logoRows = [...logo.children].filter(
      (element): element is HTMLElement => element instanceof HTMLElement && element.classList.contains("opentui-box"),
    )
    const edge = document.querySelector<HTMLElement>('[data-opentui-id="prompt-bottom-edge"]')!
    const fill = document.querySelector<HTMLElement>('[data-opentui-id="prompt-bottom-fill"]')!
    const fillCells = [...fill.querySelectorAll<HTMLElement>(":scope > .opentui-border > .opentui-border-cell")]
    return {
      logo: {
        width: logo.getBoundingClientRect().width / cell.width,
        height: logo.getBoundingClientRect().height / cell.height,
        rows: logoRows.map((row) => ({
          x: row.getBoundingClientRect().x,
          width: row.getBoundingClientRect().width / cell.width,
        })),
        escapedGlyphs: [...logo.querySelectorAll<HTMLElement>(".opentui-terminal-glyph")].filter((glyph) => {
          const bounds = glyph.getBoundingClientRect()
          const parent = glyph.parentElement!.getBoundingClientRect()
          return bounds.x < parent.x - 0.5 || bounds.right > parent.right + 0.5 || bounds.height > parent.height + 0.5
        }).length,
      },
      promptBottom: {
        width: edge.getBoundingClientRect().width / cell.width,
        height: edge.getBoundingClientRect().height / cell.height,
        fillWidth: fill.getBoundingClientRect().width / cell.width,
        cells: fillCells.length,
        glyphs: fillCells.map((element) => element.textContent),
      },
    }
  })
  expect(terminalArt.logo.width).toBeCloseTo(39, 1)
  expect(terminalArt.logo.height).toBeCloseTo(4, 1)
  expect(terminalArt.logo.rows).toHaveLength(4)
  expect(terminalArt.logo.rows.every((row) => Math.abs(row.x - terminalArt.logo.rows[0]!.x) < 0.5)).toBe(true)
  expect(terminalArt.logo.rows.every((row) => Math.abs(row.width - 39) < 0.1)).toBe(true)
  expect(terminalArt.logo.escapedGlyphs).toBe(0)
  expect(terminalArt.promptBottom.width).toBeGreaterThan(70)
  expect(terminalArt.promptBottom.height).toBeCloseTo(1, 1)
  expect(terminalArt.promptBottom.cells).toBe(Math.round(terminalArt.promptBottom.fillWidth))
  expect(terminalArt.promptBottom.glyphs.every((glyph) => glyph === "▀")).toBe(true)

  const offGrid = await page.locator("[data-opentui-id]").evaluateAll(
    (elements, dimensions) =>
      elements.flatMap((element) => {
        if (!(element instanceof HTMLElement) || element.id === "opencode" || element.offsetParent === null) return []
        const left = Number.parseFloat(element.style.left || "0") / dimensions.width
        const top = Number.parseFloat(element.style.top || "0") / dimensions.height
        return Math.abs(left - Math.round(left)) > 0.02 || Math.abs(top - Math.round(top)) > 0.02
          ? [element.dataset.opentuiId]
          : []
      }),
    cell,
  )
  expect(offGrid).toEqual([])
  expect(errors).toEqual([])

  const capture = process.env.OPENCODE_HOME_CAPTURE
  if (capture) await page.screenshot({ path: capture, fullPage: true })
})

test("anchors autocomplete above the prompt and switches Build and Plan", async ({ page }) => {
  await page.goto("./")
  await dismissProviderDialog(page)

  const prompt = page.getByPlaceholder(/Ask anything/)
  await expect(prompt).toBeVisible()
  await expect(page.getByText("Build", { exact: true })).toBeVisible()
  await prompt.press("Tab")
  await expect(page.getByText("Plan", { exact: true })).toBeVisible()
  await prompt.press("Shift+Tab")
  await expect(page.getByText("Build", { exact: true })).toBeVisible()

  await prompt.fill("/")
  await expect(page.getByText("/agents", { exact: true })).toBeVisible()
  const cell = await cellSize(page)
  const geometry = await page.evaluate(() => {
    const prompt = document.querySelector("textarea[placeholder*='Ask anything']")
    const menu = [...document.querySelectorAll<HTMLElement>(".opentui-box")].find(
      (element) => getComputedStyle(element).zIndex === "100" && element.textContent?.includes("/agents"),
    )
    if (!(prompt instanceof HTMLElement) || !menu) return
    const input = prompt.getBoundingClientRect()
    const autocomplete = menu.getBoundingClientRect()
    return {
      input: { x: input.x, y: input.y, width: input.width, height: input.height },
      autocomplete: {
        x: autocomplete.x,
        y: autocomplete.y,
        width: autocomplete.width,
        height: autocomplete.height,
      },
    }
  })
  expect(geometry).toBeDefined()
  expect(geometry!.autocomplete.y + geometry!.autocomplete.height).toBeLessThanOrEqual(geometry!.input.y + 1)
  expect(geometry!.input.y - (geometry!.autocomplete.y + geometry!.autocomplete.height)).toBeLessThanOrEqual(
    cell.height,
  )
  expect(Math.abs(geometry!.autocomplete.x - geometry!.input.x)).toBeLessThanOrEqual(cell.width * 3 + 0.5)
  expect(Math.abs(geometry!.autocomplete.width - geometry!.input.width)).toBeLessThanOrEqual(cell.width * 5 + 0.5)
  const scrollbarsHidden = await page.evaluate(() => {
    const menu = [...document.querySelectorAll<HTMLElement>(".opentui-box")].find(
      (element) => getComputedStyle(element).zIndex === "100" && element.textContent?.includes("/agents"),
    )
    const tracks = menu ? [...menu.querySelectorAll<HTMLElement>(".opentui-scrollbar-track")] : []
    return tracks.length > 0 && tracks.every((track) => getComputedStyle(track).display === "none")
  })
  expect(scrollbarsHidden).toBe(true)

  const capture = process.env.OPENCODE_VISUAL_CAPTURE
  if (capture) await page.screenshot({ path: capture, fullPage: true })
})

test("maps DOM selections to OpenTUI display-cell offsets", async ({ page }) => {
  await page.goto("./")
  await dismissProviderDialog(page)

  const prompt = page.getByPlaceholder(/Ask anything/)
  await prompt.fill("A界e\u0301👨‍👩‍👧‍👦B")
  const offsets = await page.evaluate(() => {
    const renderer = Reflect.get(globalThis, Symbol.for("opencode.browser.renderer")) as {
      currentFocusedEditor: { cursorOffset: number }
    }
    const input = document.querySelector("textarea[placeholder*='Ask anything']")
    if (!(input instanceof HTMLTextAreaElement)) return
    const end = renderer.currentFocusedEditor.cursorOffset
    renderer.currentFocusedEditor.cursorOffset = 2
    const insideWide = input.selectionStart
    renderer.currentFocusedEditor.cursorOffset = 3
    const afterWide = input.selectionStart
    return { end, insideWide, afterWide }
  })
  expect(offsets).toEqual({ end: 7, insideWide: 1, afterWide: 2 })
})

test("preserves browser paste and hides unsupported native actions", async ({ page }) => {
  await page.goto("./")
  await expect(page.getByText("Providers", { exact: true })).toHaveCount(1)
  await expect(page.getByText("Popular", { exact: true })).toHaveCount(0)
  await expect(page.getByText("(ChatGPT Plus/Pro or API key)", { exact: true })).toHaveCount(0)
  await expect(page.getByText("(API key)", { exact: true })).toHaveCount(0)
  await expect(page.getByText("Other", { exact: true })).toHaveCount(0)
  await dismissProviderDialog(page)
  const prompt = page.getByPlaceholder(/Ask anything/)

  await prompt.evaluate((element) => {
    const data = new DataTransfer()
    data.setData("text/plain", "plain browser paste")
    const event = new ClipboardEvent("paste", { bubbles: true })
    Object.defineProperty(event, "clipboardData", { value: data })
    element.dispatchEvent(event)
  })
  await expect(prompt).toHaveValue("plain browser paste")

  await prompt.fill("")
  await prompt.press("!")
  await expect(prompt).toHaveValue("!")
  await expect(page.getByText("Shell", { exact: true })).toHaveCount(0)

  await prompt.fill("/")
  await expect(page.getByText("/share", { exact: true })).toHaveCount(0)
  await expect(page.getByText("/fork", { exact: true })).toHaveCount(0)
  await expect(page.getByText("/compact", { exact: true })).toHaveCount(0)
  await expect(page.getByText("/undo", { exact: true })).toHaveCount(0)
  await expect(page.getByText("/exit", { exact: true })).toHaveCount(0)
  await expect(page.getByText("/move", { exact: true })).toHaveCount(0)

  await prompt.fill("")
  await page.keyboard.press("Control+p")
  const palette = page.getByPlaceholder("Search", { exact: true })
  await palette.fill("Exit the app")
  await expect(page.getByText("No results found", { exact: true })).toBeVisible()
  await palette.fill("Move session")
  await expect(page.getByText("No results found", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")

  const rendererDestroyed = () =>
    page.evaluate(
      () => (Reflect.get(globalThis, Symbol.for("opencode.browser.renderer")) as { isDestroyed: boolean }).isDestroyed,
    )
  expect(await rendererDestroyed()).toBe(false)
  await prompt.fill("/exit")
  await prompt.press("Enter")
  await expect.poll(rendererDestroyed).toBe(false)
})

test("inserts a credential paste once and suppresses the browser default", async ({ page }) => {
  await page.goto("./")
  await page.getByText("OpenAI", { exact: true }).click()
  const apiKey = page.getByPlaceholder("API key", { exact: true })
  await expect(apiKey).toBeVisible()

  const defaultPrevented = await apiKey.evaluate((element) => {
    const data = new DataTransfer()
    data.setData("text/plain", "sk-test-single")
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true })
    Object.defineProperty(event, "clipboardData", { value: data })
    element.dispatchEvent(event)
    return event.defaultPrevented
  })

  expect(defaultPrevented).toBe(true)
  await expect(apiKey).toHaveValue("sk-test-single")
  await page.evaluate(() => {
    window.addEventListener("copy", (event) => {
      const target = event.target
      if (!(target instanceof HTMLTextAreaElement)) return
      Reflect.set(globalThis, "__opencodeNativeCopy", target.value.slice(target.selectionStart, target.selectionEnd))
    })
  })
  await apiKey.evaluate((element) => {
    if (!(element instanceof HTMLTextAreaElement)) throw new Error("Expected the API key textarea")
    element.focus()
    element.setSelectionRange(0, element.value.length)
  })
  await page.keyboard.press("Control+c")
  await expect(apiKey).toHaveValue("sk-test-single")
  await expect(apiKey).toBeVisible()
  await page.keyboard.press("Meta+c")
  await expect.poll(() => page.evaluate(() => Reflect.get(globalThis, "__opencodeNativeCopy"))).toBe("sk-test-single")
})

test("keeps the native composition usable at a mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("./")
  const search = page.getByPlaceholder("Search")
  await expect(search).toBeVisible({ timeout: 15_000 })
  const dialog = (await search.boundingBox())!
  expect(dialog.x).toBeGreaterThanOrEqual(0)
  expect(dialog.x + dialog.width).toBeLessThanOrEqual(390)
  await dismissProviderDialog(page)

  const prompt = (await page.getByPlaceholder(/Ask anything/).boundingBox())!
  expect(prompt.x).toBeGreaterThanOrEqual(0)
  expect(prompt.x + prompt.width).toBeLessThanOrEqual(390)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test("follows the browser color scheme without forcing a dark terminal palette", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("./")
  await dismissProviderDialog(page)

  await expect
    .poll(() =>
      page.locator("#opencode").evaluate((element) => {
        const [red, green, blue] = getComputedStyle(element)
          .backgroundColor.match(/\d+(?:\.\d+)?/g)!
          .slice(0, 3)
          .map(Number)
        return {
          mode: Reflect.get(globalThis, Symbol.for("opencode.browser.renderer")).themeMode,
          light: red + green + blue,
        }
      }),
    )
    .toMatchObject({ mode: "light", light: expect.any(Number) })
  expect(
    await page.locator("#opencode").evaluate((element) =>
      getComputedStyle(element)
        .backgroundColor.match(/\d+(?:\.\d+)?/g)!
        .slice(0, 3)
        .map(Number)
        .reduce((total, value) => total + value, 0),
    ),
  ).toBeGreaterThan(500)

  await page.emulateMedia({ colorScheme: "dark" })
  await expect
    .poll(() =>
      page.locator("#opencode").evaluate((element) => ({
        mode: Reflect.get(globalThis, Symbol.for("opencode.browser.renderer")).themeMode,
        dark:
          getComputedStyle(element)
            .backgroundColor.match(/\d+(?:\.\d+)?/g)!
            .slice(0, 3)
            .map(Number)
            .reduce((total, value) => total + value, 0) < 100,
      })),
    )
    .toEqual({ mode: "dark", dark: true })
})

test("round-trips an encoded browser workspace bundle", async ({ page }) => {
  await page.goto("./")
  await dismissProviderDialog(page)
  const content = Buffer.from([0, 1, 2, 127, 128, 255, 10])
  const bundle = JSON.stringify({
    version: 2,
    files: [{ path: "bundle.txt", data: Buffer.from(content).toString("base64") }],
  })

  await page.keyboard.press("Control+p")
  const search = page.getByPlaceholder("Search")
  await expect(search).toBeVisible()
  await search.fill("Import browser workspace bundle")
  const chooser = page.waitForEvent("filechooser")
  await page.getByText("Import browser workspace bundle", { exact: true }).last().click()
  await (await chooser).setFiles({ name: "workspace.json", mimeType: "application/json", buffer: Buffer.from(bundle) })
  await expect(page.locator("#opencode")).toContainText("Imported 1 workspace files")

  await page.reload()
  await dismissProviderDialog(page)

  await page.keyboard.press("Control+p")
  await expect(search).toBeVisible()
  await search.fill("Export browser workspace")
  const download = page.waitForEvent("download")
  await page.getByText("Export browser workspace", { exact: true }).last().click()
  const saved = await download
  const path = await saved.path()
  expect(path).not.toBeNull()
  const exported = JSON.parse(await readFile(path!, "utf8")) as {
    version: number
    files: { path: string; data: string }[]
  }
  expect(exported.version).toBe(2)
  expect(exported.files).toHaveLength(1)
  expect(exported.files[0]?.path).toBe("bundle.txt")
  expect(Buffer.from(exported.files[0]!.data, "base64")).toEqual(content)
})

test("throttles live rendering and settles completely when static", async ({ page }) => {
  await page.goto("./")
  await dismissProviderDialog(page)
  await page.waitForTimeout(500)

  const liveFrames = await page.evaluate(async () => {
    const renderer = Reflect.get(globalThis, Symbol.for("opencode.browser.renderer")) as {
      frameId: number
      targetFps: number
      maxFps: number
      requestLive(): void
      dropLive(): void
    }
    const previousTarget = renderer.targetFps
    const previousMax = renderer.maxFps
    renderer.targetFps = 30
    renderer.maxFps = 30
    const start = renderer.frameId
    renderer.requestLive()
    await new Promise((resolve) => setTimeout(resolve, 400))
    renderer.dropLive()
    renderer.targetFps = previousTarget
    renderer.maxFps = previousMax
    return renderer.frameId - start
  })
  expect(liveFrames).toBeGreaterThan(3)
  expect(liveFrames).toBeLessThanOrEqual(18)

  await page.waitForTimeout(100)
  const before = await page.evaluate(
    () => (Reflect.get(globalThis, Symbol.for("opencode.browser.renderer")) as { frameId: number }).frameId,
  )
  await page.waitForTimeout(200)
  const after = await page.evaluate(
    () => (Reflect.get(globalThis, Symbol.for("opencode.browser.renderer")) as { frameId: number }).frameId,
  )
  expect(after).toBe(before)
})

test("opens native built-in dialogs through slash commands", async ({ page }) => {
  await page.goto("./")
  await dismissProviderDialog(page)
  const prompt = page.getByPlaceholder(/Ask anything/)

  for (const command of [
    { slash: "/status", title: "Status" },
    { slash: "/mcps", title: "MCPs" },
    { slash: "/skills", title: "Skills" },
    { slash: "/themes", title: "Themes" },
    { slash: "/help", title: "Help" },
  ]) {
    await prompt.fill(command.slash)
    await expect(page.getByText(command.slash, { exact: true }).last()).toBeVisible()
    await prompt.press("Enter")
    const title = page.getByText(command.title, { exact: true }).last()
    await expect(title).toBeVisible()
    await page.waitForTimeout(50)
    await page.keyboard.press("Escape")
    await expect(title).toBeHidden()
    await expect(prompt).toBeFocused()
  }
})
