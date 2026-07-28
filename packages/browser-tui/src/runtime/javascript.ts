import JavaScriptWorkerUrl from "./javascript.worker.ts?worker&url"
import {
  boundJavaScriptText,
  javascriptLimits,
  javascriptProtocolVersion,
  projectJavaScriptToolInput,
  utf8Bytes,
  type JavaScriptExecutionOptions,
  type JavaScriptExecutionResult,
  type JavaScriptHostMessage,
  type JavaScriptToolCall,
  type JavaScriptWorkerMessage,
} from "./javascript-protocol"

let active = false

export async function executeJavaScript(options: JavaScriptExecutionOptions): Promise<JavaScriptExecutionResult> {
  if (options.signal.aborted) throw new DOMException("The operation was aborted", "AbortError")
  if (utf8Bytes(options.code) > javascriptLimits.sourceBytes)
    return failure("JavaScript source is limited to 64 KiB", [])
  if (active) return failure("Another browser JavaScript execution is already running", [])
  active = true
  return run(options).finally(() => {
    active = false
  })
}

function run(options: JavaScriptExecutionOptions): Promise<JavaScriptExecutionResult> {
  return new Promise((resolve, reject) => {
    let worker: Worker
    try {
      worker = new Worker(JavaScriptWorkerUrl, { type: "module", name: "opencode-browser-javascript" })
    } catch (error) {
      resolve(failure(errorMessage(error), []))
      return
    }

    const calls: JavaScriptToolCall[] = []
    const hostController = new AbortController()
    const callIndexes = new Map<number, number>()
    const toolNames = new Set(options.tools.map((tool) => tool.name))
    let settled = false
    let running = false
    let transferredBytes = 0
    let metadataBytes = 0
    let toolQueue = Promise.resolve()
    let metadataQueue = Promise.resolve()
    let timer = setTimeout(
      () => finish(failure("The JavaScript worker did not start before the browser timeout", calls)),
      javascriptLimits.startupTimeoutMs,
    )

    const cleanup = () => {
      clearTimeout(timer)
      options.signal.removeEventListener("abort", cancel)
      hostController.abort()
      worker.terminate()
    }
    const updateToolCalls = (toolCalls: JavaScriptToolCall[]) => {
      const snapshot = structuredClone(toolCalls)
      const update = metadataQueue.then(() => options.onToolCalls(snapshot))
      metadataQueue = update.then(
        () => {},
        () => {},
      )
      return update
    }
    const finish = (result: JavaScriptExecutionResult) => {
      if (settled) return
      const unfinished = calls.some((call) => call.status === "running")
      const outcome =
        result.ok && unfinished
          ? failure("JavaScript returned before a child tool completed; await every tool call", calls)
          : result
      const changed = !outcome.ok && unfinished
      if (changed) {
        calls.forEach((call, index) => {
          if (call.status === "running") calls[index] = { ...call, status: "error" }
        })
      }
      const metadata = changed ? updateToolCalls(calls) : Promise.resolve()
      settled = true
      cleanup()
      void Promise.allSettled([toolQueue, metadata]).then((results) => {
        const rejected = results.find((item) => item.status === "rejected")
        if (rejected?.status === "rejected") {
          resolve(failure(`Failed to persist JavaScript child metadata: ${errorMessage(rejected.reason)}`, calls))
          return
        }
        resolve({ ...outcome, toolCalls: [...calls] })
      })
    }
    const cancel = () => {
      if (settled) return
      settled = true
      const changed = calls.some((call) => call.status === "running")
      calls.forEach((call, index) => {
        if (call.status === "running") calls[index] = { ...call, status: "error" }
      })
      const metadata = changed ? updateToolCalls(calls) : Promise.resolve()
      cleanup()
      void Promise.allSettled([toolQueue, metadata]).then(() =>
        reject(new DOMException("The operation was aborted", "AbortError")),
      )
    }
    const protocolFailure = (message: string) => finish(failure(message, calls))

    options.signal.addEventListener("abort", cancel, { once: true })
    if (options.signal.aborted) {
      cancel()
      return
    }
    worker.addEventListener("error", (event) =>
      finish(failure(event.message || "The JavaScript worker crashed", calls)),
    )
    worker.addEventListener("messageerror", () => protocolFailure("The JavaScript worker returned unreadable data"))
    worker.addEventListener("message", (event: MessageEvent<JavaScriptWorkerMessage>) => {
      if (settled) return
      const message = event.data
      if (message.version !== javascriptProtocolVersion) {
        protocolFailure("The JavaScript worker protocol did not match the browser runtime")
        return
      }
      if (message.type === "ready") {
        if (running) {
          protocolFailure("The JavaScript worker started more than once")
          return
        }
        running = true
        clearTimeout(timer)
        timer = setTimeout(
          () => finish(failure("JavaScript execution exceeded the 4 second browser limit", calls)),
          javascriptLimits.hardTimeoutMs,
        )
        post(worker, {
          version: javascriptProtocolVersion,
          type: "execute",
          code: options.code,
          tools: options.tools,
        })
        return
      }
      if (!running) {
        protocolFailure("The JavaScript worker returned data before it was ready")
        return
      }
      if (message.type === "tool-call") {
        void runTool(message)
        return
      }
      if (message.type === "fatal") {
        finish(failure(message.error, calls))
        return
      }
      if (message.type !== "result") {
        protocolFailure("The JavaScript worker returned an unknown message")
        return
      }
      if (message.ok) {
        if (utf8Bytes(message.output) > javascriptLimits.outputBytes) {
          protocolFailure("The JavaScript worker exceeded its output limit")
          return
        }
        finish({ ok: true, output: message.output, truncated: message.truncated, toolCalls: [...calls] })
        return
      }
      if (utf8Bytes(message.error) > javascriptLimits.outputBytes) {
        protocolFailure("The JavaScript worker exceeded its error output limit")
        return
      }
      finish({ ok: false, error: message.error, truncated: message.truncated, toolCalls: [...calls] })
    })

    async function runTool(message: Extract<JavaScriptWorkerMessage, { type: "tool-call" }>) {
      const inputBytes = serializedBytes(message.input)
      if (
        settled ||
        !Number.isSafeInteger(message.id) ||
        message.id < 1 ||
        callIndexes.has(message.id) ||
        !toolNames.has(message.name) ||
        !message.input ||
        typeof message.input !== "object" ||
        Array.isArray(message.input) ||
        inputBytes > javascriptLimits.toolMessageBytes ||
        calls.length >= javascriptLimits.maxToolCalls
      ) {
        protocolFailure("The JavaScript worker requested an invalid tool call")
        return
      }
      if (transferredBytes + inputBytes > javascriptLimits.aggregateToolBytes) {
        finish(failure("JavaScript child tools exceeded the 2 MiB aggregate transfer limit", calls))
        return
      }
      transferredBytes += inputBytes
      const index = calls.length
      const projected = projectJavaScriptToolInput(message.input)
      const projectedBytes = serializedBytes(projected)
      const shown =
        Object.keys(projected).length &&
        projectedBytes <= javascriptLimits.toolMetadataInputBytes &&
        metadataBytes + projectedBytes <= javascriptLimits.toolMetadataBytes
          ? projected
          : undefined
      if (shown) metadataBytes += projectedBytes
      calls.push({ tool: message.name, status: "running", ...(shown ? { input: shown } : {}) })
      callIndexes.set(message.id, index)
      const runningCalls = [...calls]
      const execution = toolQueue.then(async () => {
        try {
          await updateToolCalls(runningCalls)
          if (settled || options.signal.aborted) return
          const output = await options.runTool(message.name, message.input, hostController.signal)
          if (settled) return
          const outputBytes = utf8Bytes(output)
          if (
            outputBytes > javascriptLimits.toolMessageBytes ||
            transferredBytes + outputBytes > javascriptLimits.aggregateToolBytes
          ) {
            calls[index] = { ...calls[index]!, status: "error" }
            await updateToolCalls(calls)
            if (settled) return
            post(worker, {
              version: javascriptProtocolVersion,
              type: "tool-result",
              id: message.id,
              ok: false,
              error: `Tool ${message.name} output exceeds the browser execution limit`,
            })
            return
          }
          transferredBytes += outputBytes
          calls[index] = { ...calls[index]!, status: "completed" }
          await updateToolCalls(calls)
          if (settled) return
          post(worker, { version: javascriptProtocolVersion, type: "tool-result", id: message.id, ok: true, output })
        } catch (error) {
          if (settled || options.signal.aborted) return
          calls[index] = { ...calls[index]!, status: "error" }
          try {
            await updateToolCalls(calls)
          } catch (metadataError) {
            finish(failure(`Failed to persist JavaScript child metadata: ${errorMessage(metadataError)}`, calls))
            return
          }
          if (settled) return
          post(worker, {
            version: javascriptProtocolVersion,
            type: "tool-result",
            id: message.id,
            ok: false,
            error: errorMessage(error).slice(0, 8 * 1024),
          })
        }
      })
      toolQueue = execution.then(
        () => undefined,
        () => undefined,
      )
      await execution
    }
  })
}

function failure(error: string, toolCalls: JavaScriptToolCall[]): JavaScriptExecutionResult {
  const output = boundJavaScriptText(error, javascriptLimits.outputBytes)
  return { ok: false, error: output.value, truncated: output.truncated, toolCalls: [...toolCalls] }
}

function serializedBytes(value: unknown) {
  try {
    return utf8Bytes(JSON.stringify(value) ?? "null")
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function post(worker: Worker, message: JavaScriptHostMessage) {
  worker.postMessage(message)
}
