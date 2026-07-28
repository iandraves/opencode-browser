import ripgrepURL from "./fixtures/ripgrep.wasm?url"
import { ripgrepFixture } from "./fixtures/ripgrep-metadata"
import wasiSmokeURL from "./fixtures/wasi-smoke.wasm?url"
import { wasiSmokeFixture } from "./fixtures/wasi-smoke-metadata"
import type { WasiImportDescriptor, WasiMemoryPolicy, WasiModuleIntegrity, WasiTablePolicy } from "./wasi-boundary"
import type { WasiModuleID } from "./wasi-protocol"

type WasiModuleSpec = WasiModuleIntegrity & {
  id: WasiModuleID
  command: string
  url: string
  allowedImports: readonly WasiImportDescriptor[]
  memory: WasiMemoryPolicy
  tables: readonly WasiTablePolicy[]
}

export function wasiModuleSpec(id: WasiModuleID): WasiModuleSpec {
  if (id === "ripgrep")
    return {
      id,
      command: "rg",
      url: ripgrepURL,
      ...ripgrepFixture,
    }
  if (id !== "smoke") throw new Error(`WASI module is not available in the test build: ${id}`)
  return {
    id,
    command: "wasi-smoke",
    url: wasiSmokeURL,
    ...wasiSmokeFixture,
  }
}
