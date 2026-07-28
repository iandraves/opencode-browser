import { expect, test } from "bun:test"
import {
  assertAllowedWasiImports,
  assertWasiMemoryPolicy,
  assertWasiTablePolicy,
  verifyWasiModuleBytes,
} from "./wasi-boundary"
import { ripgrepFixture } from "./fixtures/ripgrep-metadata"
import { wasiSmokeFixture } from "./fixtures/wasi-smoke-metadata"

test("the generated WASI smoke fixture matches its reviewed policy", async () => {
  const bytes = new Uint8Array(await Bun.file(new URL("./fixtures/wasi-smoke.wasm", import.meta.url)).arrayBuffer())
  await verifyWasiModuleBytes(bytes, wasiSmokeFixture)
  assertWasiMemoryPolicy(bytes, wasiSmokeFixture.memory)
  assertWasiTablePolicy(bytes, wasiSmokeFixture.tables)
  const module = await WebAssembly.compile(bytes)
  expect(() => assertAllowedWasiImports(WebAssembly.Module.imports(module), wasiSmokeFixture.allowedImports)).not.toThrow()
})

test("the tracked ripgrep WASI module matches its reviewed policy", async () => {
  const bytes = new Uint8Array(await Bun.file(new URL("./fixtures/ripgrep.wasm", import.meta.url)).arrayBuffer())
  await verifyWasiModuleBytes(bytes, ripgrepFixture)
  assertWasiMemoryPolicy(bytes, ripgrepFixture.memory)
  assertWasiTablePolicy(bytes, ripgrepFixture.tables)
  const module = await WebAssembly.compile(bytes)
  expect(() => assertAllowedWasiImports(WebAssembly.Module.imports(module), ripgrepFixture.allowedImports)).not.toThrow()
})
