import ripgrepURL from "./fixtures/ripgrep.wasm?url"
import { ripgrepFixture } from "./fixtures/ripgrep-metadata"
import type { WasiImportDescriptor, WasiMemoryPolicy, WasiModuleIntegrity, WasiTablePolicy } from "./wasi-boundary"
import type { WasiModuleID } from "./wasi-protocol"

export type WasiModuleSpec = WasiModuleIntegrity & {
  id: WasiModuleID
  command: string
  url: string
  allowedImports: readonly WasiImportDescriptor[]
  memory: WasiMemoryPolicy
  tables: readonly WasiTablePolicy[]
}

const modules = {
  ripgrep: {
    id: "ripgrep",
    command: "rg",
    url: ripgrepURL,
    ...ripgrepFixture,
  },
} as const satisfies Partial<Record<WasiModuleID, WasiModuleSpec>>

export function wasiModuleSpec(id: WasiModuleID): WasiModuleSpec {
  if (id !== "ripgrep") throw new Error(`WASI module is not available in this build: ${id}`)
  return modules[id]
}
