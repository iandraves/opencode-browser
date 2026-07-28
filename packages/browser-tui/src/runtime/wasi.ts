import WasiWorkerURL from "./wasi.worker.ts?worker&url"
import {
  createWasiHostMessage,
  parseWasiWorkerMessage,
  wasiLimits,
  type WasiExecutionOptions,
  type WasiExecutionResult,
  type WasiHostMessage,
} from "./wasi-protocol"

let active = false

export class WasiExecutionBusyError extends Error {}

export async function executeWasi(options: WasiExecutionOptions): Promise<WasiExecutionResult> {
  if (options.signal.aborted) throw new DOMException("The operation was aborted", "AbortError")
  const message = createWasiHostMessage(options)
  if (active) throw new WasiExecutionBusyError("Another browser WASI execution is already running")
  active = true
  return run(message, options.signal).finally(() => {
    active = false
  })
}

function run(message: WasiHostMessage, signal: AbortSignal): Promise<WasiExecutionResult> {
  return new Promise((resolve, reject) => {
    let worker: Worker
    try {
      worker = new Worker(WasiWorkerURL, { type: "module", name: `opencode-browser-wasi-${message.module}` })
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
      return
    }

    let settled = false
    let running = false
    let timer = setTimeout(
      () => fail(new Error("The WASI worker did not start before the browser timeout")),
      wasiLimits.startupTimeoutMs,
    )
    const cleanup = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", cancel)
      worker.terminate()
    }
    const finish = (result: WasiExecutionResult) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const cancel = () => fail(new DOMException("The operation was aborted", "AbortError"))

    signal.addEventListener("abort", cancel, { once: true })
    if (signal.aborted) {
      cancel()
      return
    }
    worker.addEventListener("error", (event) => {
      event.preventDefault()
      fail(new Error(event.message || "The WASI worker crashed"))
    })
    worker.addEventListener("messageerror", () => fail(new Error("The WASI worker returned unreadable data")))
    worker.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (settled) return
      let response
      try {
        response = parseWasiWorkerMessage(event.data)
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)))
        return
      }
      if (response.type === "ready") {
        if (running) {
          fail(new Error("The WASI worker started more than once"))
          return
        }
        running = true
        clearTimeout(timer)
        timer = setTimeout(
          () => fail(new Error(`WASI execution exceeded the ${wasiLimits.hardTimeoutMs / 1000} second browser limit`)),
          wasiLimits.hardTimeoutMs,
        )
        try {
          worker.postMessage(message, [message.stdin, ...message.files.map((file) => file.data)])
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)))
        }
        return
      }
      if (!running) {
        fail(new Error("The WASI worker returned data before it was ready"))
        return
      }
      if (response.type === "fatal") {
        fail(new Error(response.error))
        return
      }
      finish({
        exitCode: response.exitCode,
        stdout: response.stdout,
        stderr: response.stderr,
        truncated: response.truncated,
      })
    })
  })
}
