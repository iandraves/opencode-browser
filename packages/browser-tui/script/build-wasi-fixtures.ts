import wabt from "wabt"
import { micropythonFixture } from "../src/runtime/fixtures/micropython-metadata"
import { ripgrepFixture } from "../src/runtime/fixtures/ripgrep-metadata"
import { wasiSmokeFixture } from "../src/runtime/fixtures/wasi-smoke-metadata"
import {
  assertWasiMemoryPolicy,
  assertWasiTablePolicy,
  verifyWasiModuleBytes,
} from "../src/runtime/wasi-boundary"

const source = new URL("../src/runtime/fixtures/wasi-smoke.wat", import.meta.url)
const output = new URL("../src/runtime/fixtures/wasi-smoke.wasm", import.meta.url)
const toolkit = await wabt()
const parsed = toolkit.parseWat("wasi-smoke.wat", await Bun.file(source).text())

try {
  parsed.resolveNames()
  parsed.validate()
  const binary = parsed.toBinary({
    canonicalize_lebs: true,
    relocatable: false,
    write_debug_names: false,
  }).buffer
  if (!WebAssembly.validate(binary)) throw new Error("WebAssembly.validate rejected the WASI smoke fixture")
  assertWasiMemoryPolicy(binary, wasiSmokeFixture.memory)
  assertWasiTablePolicy(binary, wasiSmokeFixture.tables)

  const compiled = new WebAssembly.Module(binary)
  const imports = WebAssembly.Module.imports(compiled).map((item) => ({
    module: item.module,
    name: item.name,
    kind: item.kind,
  }))
  if (JSON.stringify(imports) !== JSON.stringify(wasiSmokeFixture.allowedImports))
    throw new Error(`Unexpected WASI smoke imports: ${JSON.stringify(imports)}`)

  const sha256 = new Bun.CryptoHasher("sha256").update(binary).digest("hex")
  if (binary.byteLength !== wasiSmokeFixture.byteLength || sha256 !== wasiSmokeFixture.sha256)
    throw new Error(
      `WASI smoke fixture audit mismatch: byteLength=${binary.byteLength}, sha256=${sha256}. ` +
        "Review the canonical binary, then update wasi-smoke-metadata.ts intentionally.",
    )

  await Bun.write(output, binary)
  console.log(`Generated wasi-smoke.wasm (${binary.byteLength} bytes, sha256 ${sha256})`)
} finally {
  parsed.destroy()
}

const ripgrep = new Uint8Array(
  await Bun.file(new URL("../src/runtime/fixtures/ripgrep.wasm", import.meta.url)).arrayBuffer(),
)
const ripgrepText = new TextDecoder("latin1").decode(ripgrep)
if (["/var/folders/", "/private/var/folders/", "/home/runner/", "/Users/"].some((path) => ripgrepText.includes(path)))
  throw new Error("ripgrep WASI contains an unremapped host build path")
await verifyWasiModuleBytes(ripgrep, ripgrepFixture)
assertWasiMemoryPolicy(ripgrep, ripgrepFixture.memory)
assertWasiTablePolicy(ripgrep, ripgrepFixture.tables)
const ripgrepImports = WebAssembly.Module.imports(new WebAssembly.Module(ripgrep)).map((item) => ({
  module: item.module,
  name: item.name,
  kind: item.kind,
}))
if (JSON.stringify(ripgrepImports) !== JSON.stringify(ripgrepFixture.allowedImports))
  throw new Error(`Unexpected ripgrep WASI imports: ${JSON.stringify(ripgrepImports)}`)
console.log(`Audited ripgrep.wasm (${ripgrep.byteLength} bytes, sha256 ${ripgrepFixture.sha256})`)

const micropythonMjs = new Uint8Array(
  await Bun.file(new URL("../src/runtime/fixtures/micropython.mjs", import.meta.url)).arrayBuffer(),
)
const micropythonMjsHash = new Bun.CryptoHasher("sha256").update(micropythonMjs).digest("hex")
if (
  micropythonMjs.byteLength !== micropythonFixture.mjs.byteLength ||
  micropythonMjsHash !== micropythonFixture.mjs.sha256
)
  throw new Error(
    `MicroPython MJS audit mismatch: byteLength=${micropythonMjs.byteLength}, sha256=${micropythonMjsHash}. ` +
      "Rebuild and review the generated glue, then update micropython-metadata.ts intentionally.",
  )
const micropythonGlue = new TextDecoder().decode(micropythonMjs)
if (["eval(", "new Function", "WebSocket", "indexedDB", "importScripts"].some((value) => micropythonGlue.includes(value)))
  throw new Error("MicroPython MJS contains an unreviewed dynamic or browser capability")
if (
  !micropythonGlue.includes("var ENVIRONMENT_IS_WORKER = true;") ||
  !micropythonGlue.includes("if (Module['wasmBinary']) wasmBinary = Module['wasmBinary'];")
)
  throw new Error("MicroPython MJS no longer has the reviewed worker-only injected-Wasm loader")

const micropythonWasm = new Uint8Array(
  await Bun.file(new URL("../src/runtime/fixtures/micropython.wasm", import.meta.url)).arrayBuffer(),
)
const micropythonText = new TextDecoder("latin1").decode(micropythonWasm)
if (["/var/folders/", "/private/var/folders/", "/home/runner/", "/Users/"].some((path) => micropythonText.includes(path)))
  throw new Error("MicroPython Wasm contains an unremapped host build path")
await verifyWasiModuleBytes(micropythonWasm, micropythonFixture.wasm)
assertWasiMemoryPolicy(micropythonWasm, micropythonFixture.wasm.memory)
assertWasiTablePolicy(micropythonWasm, micropythonFixture.wasm.tables)
const micropythonModule = new WebAssembly.Module(micropythonWasm)
const micropythonImports = WebAssembly.Module.imports(micropythonModule).map((item) => ({
  module: item.module,
  name: item.name,
  kind: item.kind,
}))
if (JSON.stringify(micropythonImports) !== JSON.stringify(micropythonFixture.wasm.allowedImports))
  throw new Error(`Unexpected MicroPython Wasm imports: ${JSON.stringify(micropythonImports)}`)
const micropythonExports = WebAssembly.Module.exports(micropythonModule).map((item) => ({
  name: item.name,
  kind: item.kind,
}))
if (JSON.stringify(micropythonExports) !== JSON.stringify(micropythonFixture.wasm.exports))
  throw new Error(`Unexpected MicroPython Wasm exports: ${JSON.stringify(micropythonExports)}`)
console.log(
  `Audited MicroPython MJS/Wasm (${micropythonMjs.byteLength}/${micropythonWasm.byteLength} bytes, ` +
    `sha256 ${micropythonFixture.mjs.sha256}/${micropythonFixture.wasm.sha256})`,
)
