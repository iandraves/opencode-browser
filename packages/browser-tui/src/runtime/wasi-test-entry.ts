import { executeWasi, WasiExecutionBusyError } from "./wasi"
import type { WasiExecutionResult } from "./wasi-protocol"

export async function executeWasiSmoke(signal?: AbortSignal): Promise<WasiExecutionResult> {
  try {
    return await executeWasi({
      module: "smoke",
      args: [],
      env: {},
      stdin: new Uint8Array(),
      signal: signal ?? new AbortController().signal,
    })
  } catch (error) {
    if (error instanceof WasiExecutionBusyError) throw new Error(error.message)
    throw error
  }
}

export function executeWasiRipgrep(signal?: AbortSignal): Promise<WasiExecutionResult> {
  return executeWasi({
    module: "ripgrep",
    args: [
      "--no-config",
      "--hidden",
      "--no-ignore",
      "--threads=1",
      "--line-number",
      "--with-filename",
      "--no-heading",
      "--color=never",
      "--field-match-separator",
      "\\x1F",
      "--",
      "needlé|needle",
      ".",
    ],
    env: { NO_COLOR: "1", TERM: "dumb" },
    files: [
      { path: "src/café.ts", data: new TextEncoder().encode("const needle = 1\n") },
      { path: "README.md", data: new TextEncoder().encode("nothing here\n") },
    ],
    signal: signal ?? new AbortController().signal,
  })
}

export function installWasiSmokeTestEntry() {
  Object.defineProperty(globalThis, Symbol.for("opencode.browser.wasi.smoke"), {
    configurable: false,
    enumerable: false,
    value: executeWasiSmoke,
    writable: false,
  })
  Object.defineProperty(globalThis, Symbol.for("opencode.browser.wasi.ripgrep"), {
    configurable: false,
    enumerable: false,
    value: executeWasiRipgrep,
    writable: false,
  })
}
