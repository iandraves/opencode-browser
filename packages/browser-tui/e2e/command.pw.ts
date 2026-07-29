import { expect, test, type Page } from "@playwright/test"

test.beforeEach(async ({ page }) => {
  await page.route("https://models.dev/api.json", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
  )
})

test("runs only constrained ripgrep commands", async ({ page }) => {
  test.setTimeout(120_000)
  const wasm: string[] = []
  page.on("request", (request) => {
    if (request.url().endsWith(".wasm")) wasm.push(new URL(request.url()).pathname)
  })
  await page.goto("./")
  await dismissProviderDialog(page)
  await importWorkspace(page, {
    "scripts/check.py": "print('not executable in the browser')\n",
    "src/value.txt": "Needle from the workspace\n",
    "src/other.txt": "nothing here\n",
    "src/large.txt": `${Array.from({ length: 4000 }, (_, index) => `bulk ${String(index).padStart(4, "0")} ${"x".repeat(90)}`).join("\n")}\n`,
  })

  const removed = await openCommandPalette(page)
  await removed.fill("python scripts/check.py")
  await removed.press("Enter")
  await expect(page.locator("#opencode")).toContainText("Browser command must be rg")
  expect(wasm.some((path) => path.includes("python"))).toBe(false)

  await removed.fill('rg -i "needle" src')
  await removed.press("Enter")
  await expect(page.getByText("rg exited 0", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.locator("#opencode")).toContainText("src/value.txt:1: Needle from the workspace")
  expect(wasm.filter((path) => path.includes("ripgrep"))).toHaveLength(1)
  await page.keyboard.press("Escape")

  const large = await openCommandPalette(page)
  await large.fill("rg bulk src/large.txt")
  await large.press("Enter")
  await expect(page.getByText("rg exited 0 (truncated)", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(
    page.getByRole("region", { name: "rg command completed with exit code 0; output truncated" }),
  ).toBeFocused()
  await expect(page.locator("#opencode")).toContainText("src/large.txt:1: bulk 0000")
  await expect(page.locator("#opencode")).toContainText("pgup/pgdn · home/end")
  const output = page.locator(".opentui-scrollbox").last()
  await expect.poll(async () => Number(await output.getAttribute("data-scroll-height"))).toBeGreaterThan(20)
  await page.keyboard.press("End")
  await expect.poll(async () => Number(await output.getAttribute("data-scroll-top"))).toBeGreaterThan(0)
  await page.keyboard.press("Home")
  await expect.poll(async () => Number(await output.getAttribute("data-scroll-top"))).toBe(0)
  expect(await output.evaluate((element) => (element as HTMLElement).style.touchAction)).toBe("pinch-zoom")
  await output.evaluate((element) => {
    const touch = (type: string, y: number, active: boolean) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, "touches", { value: active ? [{ clientX: 100, clientY: y }] : [] })
      element.dispatchEvent(event)
    }
    touch("touchstart", 200, true)
    touch("touchmove", 100, true)
    touch("touchend", 100, false)
  })
  await expect.poll(async () => Number(await output.getAttribute("data-scroll-top"))).toBeGreaterThan(0)
  await page.keyboard.press("Home")
  expect(wasm.filter((path) => path.includes("ripgrep"))).toHaveLength(2)
  expect(wasm.some((path) => path.includes("python"))).toBe(false)
  await page.keyboard.press("Escape")

  const rejected = await openCommandPalette(page)
  await rejected.fill("rg --pre helper needle")
  await rejected.press("Enter")
  await expect(page.locator("#opencode")).toContainText("Unsupported ripgrep flag: --pre")
  expect(wasm.filter((path) => path.includes("ripgrep"))).toHaveLength(2)
})

async function dismissProviderDialog(page: Page) {
  const search = page.getByPlaceholder("Search")
  await expect(search).toBeVisible({ timeout: 15_000 })
  await page.keyboard.press("Escape")
  await expect(search).toBeHidden()
}

async function importWorkspace(page: Page, files: Record<string, string>) {
  const bundle = JSON.stringify({
    version: 2,
    files: Object.entries(files).map(([path, content]) => ({ path, data: Buffer.from(content).toString("base64") })),
  })
  await page.keyboard.press("Control+p")
  const search = page.getByPlaceholder("Search")
  await expect(search).toBeVisible()
  await search.fill("Import browser workspace bundle")
  const chooser = page.waitForEvent("filechooser")
  await page.getByText("Import browser workspace bundle", { exact: true }).last().click()
  await (await chooser).setFiles({ name: "workspace.json", mimeType: "application/json", buffer: Buffer.from(bundle) })
  await expect(page.locator("#opencode")).toContainText(`Imported ${Object.keys(files).length} workspace files`)
}

async function openCommandPalette(page: Page) {
  await page.keyboard.press("Control+p")
  const search = page.getByPlaceholder("Search")
  await expect(search).toBeVisible()
  await search.fill("Run read-only browser command")
  await page.getByText("Run read-only browser command", { exact: true }).last().click()
  const input = page.getByPlaceholder('rg -i "needle" src')
  await expect(input).toBeVisible()
  return input
}
