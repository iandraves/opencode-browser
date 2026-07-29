import { expect, test, type Page } from "@playwright/test"

const providerOrigin = `http://127.0.0.1:${process.env.PLAYWRIGHT_PROVIDER_PORT ?? 4174}`

test.beforeEach(async ({ page }) => {
  await page.route("https://models.dev/api.json", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
  )
})

async function connectCompatible(page: Page, scenario: string, run: string) {
  await fetch(`${providerOrigin}/reset?run=${encodeURIComponent(run)}`, { method: "POST" })
  await page.goto("./")
  await expect(page.locator("#opencode")).toContainText("Connect a provider", { timeout: 15_000 })
  await page.getByText("OpenAI-compatible", { exact: true }).click()
  const endpoint = page.getByPlaceholder("https://example.com/v1/chat/completions", { exact: true })
  await endpoint.fill(`${providerOrigin}/v1/chat/completions?scenario=${scenario}&run=${encodeURIComponent(run)}`)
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

async function connectOpenAI(page: Page) {
  await page.route("https://api.openai.com/v1/models", (route) => {
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "accept, authorization",
    }
    return route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers })
      : route.fulfill({
          status: 200,
          contentType: "application/json",
          headers,
          body: JSON.stringify({ object: "list", data: [{ id: "gpt-5", object: "model", owned_by: "openai" }] }),
        })
  })
  await page.goto("./")
  await expect(page.locator("#opencode")).toContainText("Connect a provider", { timeout: 15_000 })
  await page.getByText("OpenAI", { exact: true }).click()
  const key = page.getByPlaceholder("API key", { exact: true })
  await key.fill("test-key")
  await key.press("Enter")
  const modelSearch = page.getByPlaceholder("Search", { exact: true })
  await expect(modelSearch).toBeVisible({ timeout: 15_000 })
  await modelSearch.press("Enter")
  const variants = page.getByText("Select variant", { exact: true })
  await expect(variants).toBeVisible()
  await page.getByText("Default", { exact: true }).last().click()
  await expect(variants).toBeHidden()
  const prompt = page.getByPlaceholder(/Ask anything/)
  await expect(prompt).toBeVisible({ timeout: 15_000 })
  await expect(prompt).toBeFocused()
  return prompt
}

async function dismissProviderDialog(page: Page) {
  const search = page.getByPlaceholder("Search", { exact: true })
  await expect(search).toBeVisible({ timeout: 15_000 })
  await page.keyboard.press("Escape")
  await expect(search).toBeHidden()
}

async function longWriteLayout(page: Page) {
  return page
    .locator(".opentui-code")
    .filter({ hasText: "LONG_SINGLE_LINE_STYLE" })
    .last()
    .evaluate((element) => {
      const wrapper = element.parentElement!
      const gutter = wrapper.querySelector<HTMLElement>(".opentui-line-numbers")!
      const rows = [...gutter.querySelectorAll<HTMLElement>(".opentui-line-number")]
      const root = document.querySelector<HTMLElement>("#opencode")!
      const cellWidth = Number.parseFloat(getComputedStyle(root).getPropertyValue("--opencode-cell-width"))
      const cellHeight = Number.parseFloat(getComputedStyle(root).getPropertyValue("--opencode-cell-height"))
      const renderer = Reflect.get(globalThis, Symbol.for("opencode.browser.renderer")) as {
        root: {
          findDescendantById(id: string): { lineInfo?: { lineSources?: number[] }; width: number } | undefined
        }
      }
      const renderable = renderer.root.findDescendantById((element as HTMLElement).dataset.opentuiId ?? "")
      const sources = renderable?.lineInfo?.lineSources ?? []
      const mappedRows = sources.length
      return {
        mappedRows,
        gutterRows: rows.length,
        codeRows: Math.round(element.getBoundingClientRect().height / cellHeight),
        firstLabel: rows[0]?.textContent?.trim(),
        blankRows: rows.slice(1).filter((row) => !row.textContent?.trim()).length,
        logicalSources: new Set(sources).size,
        gutterCells: gutter.getBoundingClientRect().width / cellWidth,
        expectedGutterCells: Math.max(3, String(mappedRows).length + 2),
        shortestRow: Math.min(...rows.map((row) => row.getBoundingClientRect().height / cellHeight)),
        codeOverflow: element.scrollWidth - element.clientWidth,
        wrapperOverflow: wrapper.scrollWidth - wrapper.clientWidth,
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }
    })
}

function validLongWriteLayout(layout: Awaited<ReturnType<typeof longWriteLayout>>) {
  return (
    layout.mappedRows > 1 &&
    layout.gutterRows === layout.mappedRows &&
    layout.codeRows === layout.mappedRows &&
    layout.firstLabel === "1" &&
    layout.blankRows === layout.mappedRows - 1 &&
    layout.logicalSources === 1 &&
    Math.abs(layout.gutterCells - layout.expectedGutterCells) < 0.15 &&
    layout.shortestRow >= 0.95 &&
    layout.codeOverflow <= 1 &&
    layout.wrapperOverflow <= 1 &&
    layout.pageOverflow <= 1
  )
}

test("keeps the working indicator on fixed cells across animation cycles", async ({ page, browserName }) => {
  const prompt = await connectCompatible(page, "spinner", `spinner-${browserName}`)
  await prompt.fill("Keep working")
  await prompt.press("Enter")

  const spinner = page
    .locator(".opentui-text")
    .filter({ hasText: /^[■⬝]{8}$/ })
    .last()
  await expect(spinner).toBeVisible({ timeout: 5_000 })
  const geometry = await spinner.evaluate((element) => {
    const cell = Number.parseFloat(
      getComputedStyle(document.querySelector("#opencode")!).getPropertyValue("--opencode-cell-width"),
    )
    const spans = [...element.querySelectorAll("span")].map((span) => span.getBoundingClientRect().width)
    return { cell, spans, width: element.getBoundingClientRect().width }
  })
  expect(geometry.spans).toHaveLength(8)
  expect(geometry.spans.every((width) => Math.abs(width - geometry.cell) < 0.6)).toBe(true)
  expect(geometry.width).toBeCloseTo(geometry.cell * 8, 0)

  await page.waitForTimeout(2_250)
  await expect
    .poll(
      () =>
        spinner.locator("span").evaluateAll((elements) =>
          Math.max(
            ...elements.map((element) => {
              const inline = (element as HTMLElement).style.color
              const slash = /\/\s*([\d.]+)/.exec(inline)?.[1]
              if (slash) return Number(slash)
              const values = inline.match(/[\d.]+/g)?.map(Number) ?? []
              return values.length > 3 ? values[3]! : 1
            }),
          ),
        ),
      { timeout: 650 },
    )
    .toBeGreaterThan(0.6)
})

test("preserves intrinsic transcript height during long streamed output", async ({ page, browserName }) => {
  const prompt = await connectCompatible(page, "long-layout", `layout-${browserName}`)
  await prompt.fill("Stream a long response")
  await prompt.press("Enter")
  await expect(page.locator("#opencode")).toContainText("LAYOUT_LAST_LINE", { timeout: 15_000 })

  const markdown = page.locator(".opentui-markdown").filter({ hasText: "LAYOUT_FIRST_LINE" }).last()
  const layout = await markdown.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
    overflow: getComputedStyle(element).overflow,
  }))
  expect(layout.clientHeight).toBeGreaterThanOrEqual(layout.scrollHeight - 1)

  const root = (await page.locator("#opencode").boundingBox())!
  const input = (await page.locator("textarea.opentui-editor-input:focus").boundingBox())!
  expect(input.y).toBeGreaterThanOrEqual(root.y)
  expect(input.y + input.height).toBeLessThanOrEqual(root.y + root.height + 1)
})

test("wraps a long single-line write and refreshes its line gutter after resize", async ({ page, browserName }) => {
  await page.setViewportSize({ width: 720, height: 900 })
  const run = `long-single-line-write-${browserName}`
  const prompt = await connectCompatible(page, "long-single-line-write", run)
  await prompt.fill("Write the deterministic layout fixture")
  await prompt.press("Enter")
  await expect(page.locator("#opencode")).toContainText("LONG_SINGLE_LINE_WRITE_COMPLETE", { timeout: 15_000 })

  const code = page.locator(".opentui-code").filter({ hasText: "LONG_SINGLE_LINE_STYLE" }).last()
  await expect(code).toBeAttached()
  await expect.poll(() => longWriteLayout(page).then(validLongWriteLayout)).toBe(true)
  const initial = await longWriteLayout(page)

  await page.setViewportSize({ width: 1180, height: 900 })
  await expect
    .poll(async () => {
      const layout = await longWriteLayout(page)
      return validLongWriteLayout(layout) && layout.mappedRows < initial.mappedRows
    })
    .toBe(true)
  const wide = await longWriteLayout(page)

  await page.setViewportSize({ width: 560, height: 900 })
  await expect
    .poll(async () => {
      const layout = await longWriteLayout(page)
      return validLongWriteLayout(layout) && layout.mappedRows > wide.mappedRows
    })
    .toBe(true)

  const requests = await fetch(`${providerOrigin}/requests?run=${encodeURIComponent(run)}`).then(
    (response) =>
      response.json() as Promise<
        {
          body: {
            messages?: { role?: string; content?: string }[]
            tools?: {
              function?: { name?: string; parameters?: { properties?: Record<string, { description?: string }> } }
            }[]
          }
        }[]
      >,
  )
  const system = requests[0]?.body.messages?.find((message) => message.role === "system")?.content
  const write = requests[0]?.body.tools?.find((tool) => tool.function?.name === "write")
  expect(system).toContain("Write conventional human-readable files with normal line breaks and indentation")
  expect(system).toContain("prefer a direct leaf tool for a single operation")
  expect(write?.function?.parameters?.properties?.content?.description).toContain("do not minify")
})

test("renders the prompt cursor as a terminal block", async ({ page }) => {
  await page.goto("./")
  await dismissProviderDialog(page)
  const prompt = page.getByPlaceholder(/Ask anything/)
  await prompt.fill("cursor")
  await prompt.focus()

  const cursor = prompt.locator("..").locator(".opentui-editor-cursor")
  await expect(cursor).toBeVisible()
  const geometry = await cursor.evaluate((element) => {
    const cell = getComputedStyle(document.querySelector("#opencode")!)
    const bounds = element.getBoundingClientRect()
    return {
      width: bounds.width,
      height: bounds.height,
      cellWidth: Number.parseFloat(cell.getPropertyValue("--opencode-cell-width")),
      cellHeight: Number.parseFloat(cell.getPropertyValue("--opencode-cell-height")),
      style: element.getAttribute("data-style"),
      blinking: element.getAttribute("data-blinking"),
      animation: getComputedStyle(element).animationName,
    }
  })
  expect(geometry.style).toBe("block")
  expect(geometry.blinking).toBe("true")
  expect(geometry.animation).toBe("opentui-blink")
  expect(geometry.width).toBeCloseTo(geometry.cellWidth, 0)
  expect(geometry.height).toBeCloseTo(geometry.cellHeight, 0)
  await expect(prompt).toHaveCSS("caret-color", "rgba(0, 0, 0, 0)")

  const editor = prompt.locator("..")
  const columns = await editor.evaluate((element) => {
    const cell = Number.parseFloat(
      getComputedStyle(document.querySelector("#opencode")!).getPropertyValue("--opencode-cell-width"),
    )
    return Math.round(element.getBoundingClientRect().width / cell)
  })
  for (const length of [columns - 1, columns, columns + 1]) {
    await prompt.fill("x".repeat(length))
    await expect(cursor).toBeVisible()
    const position = await Promise.all([cursor.boundingBox(), editor.boundingBox()])
    expect(position[0]!.x).toBeGreaterThanOrEqual(position[1]!.x)
    expect(position[0]!.x + position[0]!.width).toBeLessThanOrEqual(position[1]!.x + position[1]!.width + 1)
    expect(position[0]!.y).toBeGreaterThanOrEqual(position[1]!.y)
    expect(position[0]!.y + position[0]!.height).toBeLessThanOrEqual(position[1]!.y + position[1]!.height + 1)
  }
  await page.emulateMedia({ reducedMotion: "reduce" })
  await expect(cursor).toHaveCSS("animation-name", "none")
})

test("uses native browser copy for selected prompt text", async ({ page }) => {
  await page.addInitScript(() => {
    window.addEventListener("copy", (event) => {
      const target = event.target
      if (!(target instanceof HTMLTextAreaElement)) return
      Reflect.set(globalThis, "__opencodeNativeCopy", target.value.slice(target.selectionStart, target.selectionEnd))
    })
  })
  await page.goto("./")
  await dismissProviderDialog(page)
  const prompt = page.getByPlaceholder(/Ask anything/)
  await prompt.fill("copy prompt text")
  await prompt.evaluate((element) => {
    if (!(element instanceof HTMLTextAreaElement)) throw new Error("Expected the prompt textarea")
    element.focus()
    element.setSelectionRange(0, 4)
  })

  await page.keyboard.press("Control+c")
  await expect(prompt).toHaveValue("copy prompt text")
  await expect
    .poll(() =>
      prompt.evaluate((element) =>
        element instanceof HTMLTextAreaElement ? [element.selectionStart, element.selectionEnd] : [],
      ),
    )
    .toEqual([0, 4])
  await page.keyboard.press("Meta+c")
  await expect.poll(() => page.evaluate(() => Reflect.get(globalThis, "__opencodeNativeCopy"))).toBe("copy")
  await expect(prompt).toHaveValue("copy prompt text")
})

test("keeps transcript selection until the user explicitly copies it", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: async () => "",
        writeText: async (text: string) => Reflect.set(globalThis, "__opencodeCopied", text),
      },
    })
  })
  await page.goto("./")
  await dismissProviderDialog(page)
  const target = page.locator(".opentui-text").filter({ hasText: "Run /connect" }).last()
  await expect(target).toBeVisible()

  const selected = await target.evaluate((element) => {
    const expected = "Run /connect"
    const start = (element.textContent ?? "").indexOf(expected)
    if (start === -1) return { text: "", renderables: [] }
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const nodes: { node: Text; start: number; end: number }[] = []
    let offset = 0
    while (walker.nextNode()) {
      const node = walker.currentNode as Text
      nodes.push({ node, start: offset, end: offset + node.data.length })
      offset += node.data.length
    }
    const first = nodes.find((item) => start >= item.start && start < item.end)
    const last = nodes.find((item) => start + expected.length > item.start && start + expected.length <= item.end)
    if (!first || !last) return { text: "", renderables: [] }
    const range = document.createRange()
    range.setStart(first.node, start - first.start)
    range.setEnd(last.node, start + expected.length - last.start)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }))
    const renderer = Reflect.get(globalThis, Symbol.for("opencode.browser.renderer")) as {
      getSelection(): { getSelectedText(): string; selectedRenderables: { id: string }[] } | null
    }
    const mapped = renderer.getSelection()
    return {
      text: mapped?.getSelectedText() ?? "",
      renderables: mapped?.selectedRenderables.map((renderable) => renderable.id) ?? [],
    }
  })
  expect(selected.text).toBe("Run /connect")
  expect(selected.renderables.length).toBeGreaterThan(0)
  expect(await page.evaluate(() => Reflect.get(globalThis, "__opencodeCopied"))).toBeUndefined()
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("Run /connect")
  await page.keyboard.press("Control+c")
  await expect.poll(() => page.evaluate(() => Reflect.get(globalThis, "__opencodeCopied"))).toBe("Run /connect")
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("Run /connect")

  await page.evaluate(() => Reflect.deleteProperty(globalThis, "__opencodeCopied"))
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  const bounds = (await target.boundingBox())!
  const cellWidth = await page
    .locator("#opencode")
    .evaluate((element) => Number.parseFloat(getComputedStyle(element).getPropertyValue("--opencode-cell-width")))
  await page.mouse.move(bounds.x + 1, bounds.y + bounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(bounds.x + cellWidth * 13, bounds.y + bounds.height / 2, { steps: 10 })
  await page.mouse.up()
  expect(await page.evaluate(() => Reflect.get(globalThis, "__opencodeCopied"))).toBeUndefined()
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? "")).toContain("Run /connect")
})

test("keeps dialog selections native on mouseup and right-click", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: async () => "",
        writeText: async (text: string) => Reflect.set(globalThis, "__opencodeCopied", text),
      },
    })
  })
  await page.goto("./")
  const target = page.getByText("Connect a provider", { exact: true }).last()
  const selection = await target.evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    const mouseup = new MouseEvent("mouseup", { bubbles: true, cancelable: true })
    element.dispatchEvent(mouseup)
    const selected = selection?.toString()
    const rightClick = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 2 })
    element.dispatchEvent(rightClick)
    return { mouseup: mouseup.defaultPrevented, rightClick: rightClick.defaultPrevented, text: selected }
  })

  expect(selection).toEqual({ mouseup: false, rightClick: false, text: "Connect a provider" })
  expect(await page.evaluate(() => Reflect.get(globalThis, "__opencodeCopied"))).toBeUndefined()
})

test("renders streamed provider reasoning through the native thinking lifecycle", async ({ page, browserName }) => {
  const prompt = await connectCompatible(page, "reasoning", `reasoning-${browserName}`)
  await prompt.fill("Think first")
  await prompt.press("Enter")

  await expect(page.getByText(/^Thinking/).last()).toBeVisible({ timeout: 5_000 })
  await expect(page.locator("#opencode")).toContainText("Reasoning lifecycle complete.", { timeout: 15_000 })
  const thought = page.getByText(/^Thought/).last()
  await expect(thought).toBeVisible()
  await thought.click()
  await expect(page.locator("#opencode")).toContainText("Inspecting the workspace. The files are consistent.")
  await expect(page.locator("#opencode")).not.toContainText("reasoning_content")
})

test("exposes model variants and lowers the selected effort into the provider request", async ({ page, context }) => {
  let requestBody: Record<string, unknown> | undefined
  await context.route("https://api.openai.com/v1/responses", async (route) => {
    requestBody = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: 'data: {"type":"response.output_text.delta","delta":"Variant complete."}\n\ndata: {"type":"response.completed","response":{}}\n\n',
    })
  })
  const prompt = await connectOpenAI(page)
  await prompt.fill("/variants")
  await expect(page.getByText("Switch model variant", { exact: true })).toBeVisible({ timeout: 15_000 })
  await prompt.press("Enter")
  await expect(page.getByText("Select variant", { exact: true })).toBeVisible()
  const filter = page.getByPlaceholder("Search", { exact: true })
  await filter.fill("x".repeat(201))
  const filterHeight = await filter.evaluate((element) => element.getBoundingClientRect().height)
  const cellHeight = await page
    .locator("#opencode")
    .evaluate((element) => Number.parseFloat(getComputedStyle(element).getPropertyValue("--opencode-cell-height")))
  expect(filterHeight).toBeCloseTo(cellHeight, 0)
  const filterCursor = filter.locator("..").locator(".opentui-editor-cursor")
  await expect(filterCursor).toBeVisible()
  const [filterCursorBounds, filterBounds] = await Promise.all([
    filterCursor.boundingBox(),
    filter.locator("..").boundingBox(),
  ])
  expect(filterCursorBounds!.x).toBeGreaterThanOrEqual(filterBounds!.x)
  expect(filterCursorBounds!.x + filterCursorBounds!.width).toBeLessThanOrEqual(
    filterBounds!.x + filterBounds!.width + 1,
  )
  await filter.clear()
  await page.getByText("high", { exact: true }).last().click()
  await expect(page.locator("#opencode")).toContainText("high")

  await prompt.fill("Use high reasoning")
  await prompt.press("Enter")
  await expect(page.locator("#opencode")).toContainText("Variant complete.", { timeout: 15_000 })
  await expect.poll(() => requestBody).toMatchObject({ reasoning: { effort: "high", summary: "auto" } })
})
