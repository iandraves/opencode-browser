import PythonWorkerURL from "./python.worker.ts?worker&url"
import {
  createPythonHostMessage,
  parsePythonWorkerMessage,
  pythonLimits,
  type PythonExecutionOptions,
  type PythonExecutionResult,
  type PythonHostMessage,
} from "./python-protocol"

let active = false

export class PythonExecutionBusyError extends Error {}

export async function executePython(options: PythonExecutionOptions): Promise<PythonExecutionResult> {
  if (options.signal.aborted) throw new DOMException("The operation was aborted", "AbortError")
  const message = createPythonHostMessage(options)
  if (active) throw new PythonExecutionBusyError("Another browser Python execution is already running")
  active = true
  return run(message, options.signal).finally(() => {
    active = false
  })
}

function run(message: PythonHostMessage, signal: AbortSignal): Promise<PythonExecutionResult> {
  return new Promise((resolve, reject) => {
    let worker: Worker
    try {
      worker = new Worker(PythonWorkerURL, { type: "module", name: "opencode-browser-python" })
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
      return
    }

    let settled = false
    let ready = false
    let running = false
    let timer = setTimeout(
      () => fail(new Error("The Python worker did not initialize before the browser timeout")),
      pythonLimits.startupTimeoutMs,
    )
    const cleanup = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", cancel)
      worker.terminate()
    }
    const finish = (result: PythonExecutionResult) => {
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
      fail(new Error(event.message || "The Python worker crashed"))
    })
    worker.addEventListener("messageerror", () => fail(new Error("The Python worker returned unreadable data")))
    worker.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (settled) return
      const parsed = attempt(() => parsePythonWorkerMessage(event.data))
      if ("error" in parsed) {
        fail(parsed.error)
        return
      }
      const response = parsed.value
      if (response.type === "ready") {
        if (ready || running) {
          fail(new Error("The Python worker initialized more than once"))
          return
        }
        ready = true
        clearTimeout(timer)
        timer = setTimeout(
          () => fail(new Error("The Python worker did not prepare the workspace before the browser timeout")),
          pythonLimits.preparationTimeoutMs,
        )
        try {
          worker.postMessage(message, message.files.map((file) => file.data))
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)))
        }
        return
      }
      if (response.type === "running") {
        if (!ready || running) {
          fail(new Error("The Python worker entered an invalid running state"))
          return
        }
        running = true
        clearTimeout(timer)
        timer = setTimeout(
          () => fail(new Error(`Python execution exceeded the ${pythonLimits.hardTimeoutMs / 1000} second browser limit`)),
          pythonLimits.hardTimeoutMs,
        )
        return
      }
      if (response.type === "fatal") {
        fail(new Error(response.error))
        return
      }
      if (!running) {
        fail(new Error("The Python worker returned a result before execution started"))
        return
      }
      finish(response)
    })
  })
}

function attempt<T>(run: () => T): { value: T } | { error: Error } {
  try {
    return { value: run() }
  } catch (error) {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }
}
