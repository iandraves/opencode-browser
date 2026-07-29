import { fileURLToPath } from "node:url"
import { ripgrepFixture } from "../src/runtime/fixtures/ripgrep-metadata"
import { verifyWasiModuleBytes } from "../src/runtime/wasi-boundary"

const root = new URL("../dist/", import.meta.url)
const files = [...new Bun.Glob("**/*").scanSync({ cwd: fileURLToPath(root), onlyFiles: true })]
if (!files.includes("index.html")) throw new Error("Build the browser TUI before auditing its production artifact")

const smokeAssets = files.filter((path) => /(?:^|\/)wasi-smoke(?:[-.])/.test(path))
const productionCode = await Promise.all(
  files
    .filter((path) => path.endsWith(".js") || path.endsWith(".map") || path.endsWith(".html"))
    .map(async (path) => ({ path, source: await Bun.file(new URL(path, root)).text() })),
)
const smokeCode = productionCode.filter(
  (file) =>
    !file.path.endsWith(".map") &&
    (file.source.includes("opencode.browser.wasi.smoke") || file.source.includes("wasi-smoke")),
)
if (smokeAssets.length || smokeCode.length)
  throw new Error(
    `Production artifact contains the WASI smoke harness: ${[...smokeAssets, ...smokeCode.map((file) => file.path)].join(", ")}`,
  )

const ripgrepAssets = files.filter((path) => /(?:^|\/)ripgrep(?:[-.]).*\.wasm$/.test(path))
if (ripgrepAssets.length !== 1)
  throw new Error(`Production artifact must contain exactly one ripgrep WASI module, found ${ripgrepAssets.length}`)
await verifyWasiModuleBytes(
  new Uint8Array(await Bun.file(new URL(ripgrepAssets[0]!, root)).arrayBuffer()),
  ripgrepFixture,
)
const pythonAssets = files.filter((path) => /(?:^|[./-])(?:micro)?python(?:[./-]|$)/i.test(path))
if (pythonAssets.length)
  throw new Error(`Production artifact contains a removed Python runtime: ${pythonAssets.join(", ")}`)
const pythonSignatures = [
  "MicroPython",
  "micropython",
  "mp_opencode_",
  "createMicroPythonModule",
  "python.worker.ts",
  "python-protocol.ts",
  "python-snapshot.ts",
]
const pythonCode = productionCode.filter((file) =>
  pythonSignatures.some((signature) => file.source.includes(signature)),
)
if (pythonCode.length)
  throw new Error(
    `Production artifact contains removed Python runtime code: ${pythonCode.map((file) => file.path).join(", ")}`,
  )
const notices = files.includes("THIRD_PARTY_NOTICES.txt")
  ? await Bun.file(new URL("THIRD_PARTY_NOTICES.txt", root)).text()
  : ""
if (
  !notices.includes(ripgrepFixture.source.commit) ||
  !notices.includes("Rust Standard Library") ||
  !notices.includes("@bjorn3/browser_wasi_shim 0.4.2") ||
  notices.includes("MicroPython Browser Runtime")
)
  throw new Error("Production artifact is missing complete runtime third-party notices")

console.log(
  `Audited ${files.length} production files; ripgrep is pinned, Python is absent, and no WASI smoke harness is present`,
)
