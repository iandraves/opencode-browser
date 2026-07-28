import { expect, test } from "@playwright/test"

test("runs the pinned WASI smoke module without navigation or external network", async ({ page }) => {
  const requests: string[] = []
  const errors: string[] = []
  let mainNavigations = 0
  page.on("request", (request) => requests.push(request.url()))
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text())
  })
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) mainNavigations += 1
  })

  await page.goto("./?__opencode_internal=wasi-smoke")
  await page.waitForFunction(
    () => ["ready", "failed"].includes(document.documentElement.dataset.opencodeRuntime ?? ""),
    undefined,
    { timeout: 15_000 },
  )
  expect(await page.locator("html").getAttribute("data-opencode-runtime"), errors.join("\n")).toBe("ready")
  requests.length = 0
  const navigationCount = mainNavigations
  const location = page.url()

  const result = await page.evaluate(async () => {
    const execute = Reflect.get(globalThis, Symbol.for("opencode.browser.wasi.smoke")) as
      | (() => Promise<{ exitCode: number; stdout: string; stderr: string; truncated: boolean }>)
      | undefined
    if (!execute) throw new Error("The internal WASI smoke entry is unavailable")
    return execute()
  })

  expect(result).toEqual({ exitCode: 0, stdout: "ok\n", stderr: "", truncated: false })
  expect(page.url()).toBe(location)
  expect(mainNavigations).toBe(navigationCount)
  expect(requests.filter((url) => /\/wasi-smoke(?:-[^/]+)?\.wasm$/.test(new URL(url).pathname))).toHaveLength(1)
  expect(requests.filter((url) => new URL(url).origin !== new URL(location).origin)).toEqual([])
  expect(errors).toEqual([])
})

test("runs pinned ripgrep against a read-only Unicode workspace", async ({ page }) => {
  const requests: string[] = []
  const errors: string[] = []
  page.on("request", (request) => requests.push(request.url()))
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text())
  })
  page.on("pageerror", (error) => errors.push(error.message))

  await page.goto("./?__opencode_internal=wasi-smoke")
  await page.waitForFunction(
    () => ["ready", "failed"].includes(document.documentElement.dataset.opencodeRuntime ?? ""),
    undefined,
    { timeout: 15_000 },
  )
  expect(await page.locator("html").getAttribute("data-opencode-runtime"), errors.join("\n")).toBe("ready")
  requests.length = 0

  const result = await page.evaluate(async () => {
    const execute = Reflect.get(globalThis, Symbol.for("opencode.browser.wasi.ripgrep")) as
      | (() => Promise<{ exitCode: number; stdout: string; stderr: string; truncated: boolean }>)
      | undefined
    if (!execute) throw new Error("The internal ripgrep WASI entry is unavailable")
    return execute()
  })

  expect(result).toEqual({
    exitCode: 0,
    stdout: "./src/café.ts\u001f1\u001fconst needle = 1\n",
    stderr: "",
    truncated: false,
  })
  expect(requests.filter((url) => /\/ripgrep(?:-[^/]+)?\.wasm$/.test(new URL(url).pathname))).toHaveLength(1)
  expect(requests.filter((url) => new URL(url).origin !== new URL(page.url()).origin)).toEqual([])
  expect(errors).toEqual([])
})
