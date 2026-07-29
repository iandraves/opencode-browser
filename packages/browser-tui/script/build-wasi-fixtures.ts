import wabt from "wabt"
import { ripgrepFixture } from "../src/runtime/fixtures/ripgrep-metadata"
import { wasiSmokeFixture } from "../src/runtime/fixtures/wasi-smoke-metadata"
import { assertWasiMemoryPolicy, assertWasiTablePolicy, verifyWasiModuleBytes } from "../src/runtime/wasi-boundary"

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
