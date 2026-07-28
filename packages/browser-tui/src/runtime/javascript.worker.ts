/// <reference lib="webworker" />

import { CodeMode, Tool, toolError } from "@opencode-ai/codemode/execution"
import { Effect } from "effect"
import {
  boundJavaScriptText,
  javascriptLimits,
  javascriptProtocolVersion,
  utf8Bytes,
  type JavaScriptHostMessage,
  type JavaScriptToolDefinition,
  type JavaScriptWorkerMessage,
} from "./javascript-protocol"

const scope = self as DedicatedWorkerGlobalScope
const pending = new Map<number, { resolve(output: string): void; reject(error: Error): void }>()
let callSequence = 0
let started = false

scope.addEventListener("message", (event: MessageEvent<JavaScriptHostMessage>) => {
  const message = event.data
  if (message.version !== javascriptProtocolVersion) return
  if (message.type === "tool-result") {
    const call = pending.get(message.id)
    if (!call) return
    pending.delete(message.id)
    if (message.ok && utf8Bytes(message.output) <= javascriptLimits.toolMessageBytes) call.resolve(message.output)
    else if (message.ok) call.reject(new Error("Tool output exceeds the browser execution limit"))
    else call.reject(new Error(message.error))
    return
  }
  if (message.type !== "execute" || started) {
    terminal({ version: javascriptProtocolVersion, type: "fatal", error: "Invalid JavaScript worker request" })
    return
  }
  started = true
  void run(message)
})

post({ version: javascriptProtocolVersion, type: "ready" })

async function run(message: Extract<JavaScriptHostMessage, { type: "execute" }>) {
  try {
    if (utf8Bytes(message.code) > javascriptLimits.sourceBytes) throw new Error("JavaScript source exceeds the limit")
    if (message.tools.length > javascriptLimits.maxToolCalls)
      throw new Error("JavaScript tool catalog exceeds the limit")
    const tools = Object.fromEntries(message.tools.map((tool) => [tool.name, definition(tool)])) as Record<
      string,
      Tool.Definition
    >
    const result = await Effect.runPromise(
      CodeMode.execute({
        code: message.code,
        tools,
        limits: {
          timeoutMs: javascriptLimits.timeoutMs,
          maxToolCalls: javascriptLimits.maxToolCalls,
          maxOutputBytes: javascriptLimits.outputBytes,
        },
      }),
    )
    const logs = result.logs?.length ? `\n\nLogs:\n${result.logs.join("\n")}` : ""
    if (!result.ok) {
      const suggestions = (result.error.suggestions ?? []).filter(
        (suggestion) => !result.error.message.includes(suggestion),
      )
      const output = boundJavaScriptText(
        `${[result.error.message, ...suggestions].join("\n")}${logs}`,
        javascriptLimits.outputBytes,
      )
      terminal({
        version: javascriptProtocolVersion,
        type: "result",
        ok: false,
        error: output.value,
        truncated: Boolean(result.truncated || output.truncated),
      })
      return
    }
    const value = typeof result.value === "string" ? result.value : (JSON.stringify(result.value, null, 2) ?? "null")
    const output = boundJavaScriptText(`${value}${logs}`, javascriptLimits.outputBytes)
    terminal({
      version: javascriptProtocolVersion,
      type: "result",
      ok: true,
      output: output.value,
      truncated: Boolean(result.truncated || output.truncated),
    })
  } catch (error) {
    terminal({
      version: javascriptProtocolVersion,
      type: "fatal",
      error: boundJavaScriptText(errorMessage(error), javascriptLimits.outputBytes).value,
    })
  }
}

function definition(tool: JavaScriptToolDefinition) {
  return Tool.make({
    description: tool.description,
    input: tool.inputSchema as Tool.JsonSchema,
    run: (input) =>
      Effect.tryPromise({
        try: () => requestTool(tool.name, input),
        catch: (error) => toolError(errorMessage(error)),
      }),
  })
}

function requestTool(name: string, input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    return Promise.reject(new Error(`Tool ${name} requires an object input`))
  const value = input as Record<string, unknown>
  if (serializedBytes(value) > javascriptLimits.toolMessageBytes)
    return Promise.reject(new Error(`Tool ${name} input exceeds the browser execution limit`))
  const id = ++callSequence
  post({ version: javascriptProtocolVersion, type: "tool-call", id, name, input: value })
  return new Promise<string>((resolve, reject) => pending.set(id, { resolve, reject }))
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

function post(message: JavaScriptWorkerMessage) {
  scope.postMessage(message)
}

function terminal(message: JavaScriptWorkerMessage) {
  post(message)
  scope.close()
}
