import { expect, test, type Page } from "@playwright/test"

test.beforeEach(async ({ page }) => {
  await page.route("https://models.dev/api.json", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
  )
})

test("runs only read-only Python files and constrained ripgrep commands", async ({ page }) => {
  test.setTimeout(120_000)
  const wasm: string[] = []
  page.on("request", (request) => {
    if (request.url().endsWith(".wasm")) wasm.push(new URL(request.url()).pathname)
  })
  await page.goto("./")
  await dismissProviderDialog(page)
  await importWorkspace(page, {
    "scripts/check.py": [
      "import os",
      "import sys",
      'print("ARGV=" + repr(sys.argv))',
      'print("CWD=" + os.getcwd())',
      'print("FILE=" + __file__)',
      'marker = "shared-main"',
      "import __main__",
      'print("MAIN=" + __main__.marker)',
      'print(open("src/value.txt").read(), end="")',
      "try:",
      ' open("created.txt", "w")',
      "except OSError as error:",
      ' print("READ_ONLY=" + str(error))',
    ].join("\n"),
    "scripts/bom.py": "\uFEFFprint('\\ufeffBOM=ok')\n",
    "scripts/exit.py": "import sys\nsys.stderr.write('detail ' + 'x' * 9000 + '\\n')\nraise SystemExit((1 << 200) + 7)\n",
    "scripts/loop.py": "while True:\n pass\n",
    "src/value.txt": "Needle from the workspace\n",
    "src/other.txt": "nothing here\n",
    "src/large.txt": `${Array.from({ length: 4000 }, (_, index) => `bulk ${String(index).padStart(4, "0")} ${"x".repeat(90)}`).join("\n")}\n`,
  })

  const python = await openCommandPalette(page)
  await python.fill('python scripts/check.py "argument with spaces" ";" "$HOME"')
  await python.press("Enter")
  await expect(page.getByText("python exited 0", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.locator("#opencode")).toContainText("ARGV=['/workspace/scripts/check.py', 'argument with spaces', ';', '$HOME']")
  await expect(page.locator("#opencode")).toContainText("CWD=/workspace")
  await expect(page.locator("#opencode")).toContainText("FILE=/workspace/scripts/check.py")
  await expect(page.locator("#opencode")).toContainText("MAIN=shared-main")
  await expect(page.locator("#opencode")).toContainText("Needle from the workspace")
  await expect(page.locator("#opencode")).toContainText("READ_ONLY=")
  expect(wasm.filter((path) => path.includes("micropython"))).toHaveLength(1)
  await page.keyboard.press("Escape")

  const bom = await openCommandPalette(page)
  await bom.fill("python scripts/bom.py")
  await bom.press("Enter")
  await expect(page.getByText("python exited 0", { exact: true })).toBeVisible({ timeout: 30_000 })
  expect(await page.locator("#opencode").textContent()).toContain("\uFEFFBOM=ok")
  expect(wasm.filter((path) => path.includes("micropython"))).toHaveLength(2)
  await page.keyboard.press("Escape")

  const exiting = await openCommandPalette(page)
  await exiting.fill("python scripts/exit.py")
  await exiting.press("Enter")
  await expect(page.getByText("python exited 7", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.locator("#opencode")).toContainText("detail xxxxxxxxx")
  expect(wasm.filter((path) => path.includes("micropython"))).toHaveLength(3)
  await page.keyboard.press("Escape")

  const prompt = page.getByPlaceholder(/Ask anything/)
  await prompt.fill("/command")
  await prompt.press("Enter")
  const ripgrep = page.getByPlaceholder('python scripts/check.py "argument"')
  await expect(ripgrep).toBeVisible()
  await ripgrep.fill('rg -i "needle" src')
  await ripgrep.press("Enter")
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
  await page.keyboard.press("Escape")

  const rejected = await openCommandPalette(page)
  await rejected.fill("rg --pre helper needle")
  await rejected.press("Enter")
  await expect(page.locator("#opencode")).toContainText("Unsupported ripgrep flag: --pre")
  expect(wasm.filter((path) => path.includes("ripgrep"))).toHaveLength(2)
  await page.keyboard.press("Escape")

  const looping = await openCommandPalette(page)
  await looping.fill("python scripts/loop.py")
  await looping.press("Enter")
  await expect(page.locator("#opencode")).toContainText("Running python in a fresh read-only worker")
  await page.keyboard.press("Escape")
  await expect(page.getByText("python exited 124", { exact: true })).toBeHidden()

  const afterCancel = await openCommandPalette(page)
  await afterCancel.fill("rg Needle src/value.txt")
  await afterCancel.press("Enter")
  await expect(page.getByText("rg exited 0", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.locator("#opencode")).not.toContainText("created.txt")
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
  const input = page.getByPlaceholder('python scripts/check.py "argument"')
  await expect(input).toBeVisible()
  return input
}
