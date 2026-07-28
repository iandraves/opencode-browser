export const javascriptProtocolVersion = 1

export const javascriptLimits = {
  sourceBytes: 64 * 1024,
  outputBytes: 64 * 1024,
  toolMessageBytes: 256 * 1024,
  aggregateToolBytes: 2 * 1024 * 1024,
  toolMetadataBytes: 64 * 1024,
  toolMetadataInputBytes: 8 * 1024,
  maxToolCalls: 32,
  timeoutMs: 3_000,
  hardTimeoutMs: 4_000,
  startupTimeoutMs: 15_000,
} as const

export type JavaScriptToolDefinition = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export type JavaScriptToolCall = {
  tool: string
  status: "running" | "completed" | "error"
  input?: Record<string, unknown>
}

export type JavaScriptExecutionResult =
  | { ok: true; output: string; truncated: boolean; toolCalls: JavaScriptToolCall[] }
  | { ok: false; error: string; truncated: boolean; toolCalls: JavaScriptToolCall[] }

export type JavaScriptExecutionOptions = {
  code: string
  tools: JavaScriptToolDefinition[]
  signal: AbortSignal
  runTool(name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<string>
  onToolCalls(toolCalls: JavaScriptToolCall[]): void | Promise<void>
}

const javascriptToolMetadataFields = [
  "filePath",
  "path",
  "pattern",
  "include",
  "offset",
  "limit",
  "replaceAll",
] as const

export function projectJavaScriptToolInput(input: Record<string, unknown>) {
  return Object.fromEntries(
    javascriptToolMetadataFields.flatMap((field) => {
      const value = input[field]
      return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
        ? [[field, value]]
        : []
    }),
  )
}

export type JavaScriptHostMessage =
  | {
      version: typeof javascriptProtocolVersion
      type: "execute"
      code: string
      tools: JavaScriptToolDefinition[]
    }
  | {
      version: typeof javascriptProtocolVersion
      type: "tool-result"
      id: number
      ok: true
      output: string
    }
  | {
      version: typeof javascriptProtocolVersion
      type: "tool-result"
      id: number
      ok: false
      error: string
    }

export type JavaScriptWorkerMessage =
  | { version: typeof javascriptProtocolVersion; type: "ready" }
  | {
      version: typeof javascriptProtocolVersion
      type: "tool-call"
      id: number
      name: string
      input: Record<string, unknown>
    }
  | {
      version: typeof javascriptProtocolVersion
      type: "result"
      ok: true
      output: string
      truncated: boolean
    }
  | {
      version: typeof javascriptProtocolVersion
      type: "result"
      ok: false
      error: string
      truncated: boolean
    }
  | { version: typeof javascriptProtocolVersion; type: "fatal"; error: string }

export function utf8Bytes(value: string) {
  return new TextEncoder().encode(value).byteLength
}

export function boundJavaScriptText(value: string, maxBytes: number) {
  const bytes = new TextEncoder().encode(value)
  if (bytes.byteLength <= maxBytes) return { value, truncated: false }
  const marker = "\n... output truncated ..."
  const budget = Math.max(0, maxBytes - utf8Bytes(marker))
  const decoded = new TextDecoder().decode(bytes.slice(0, budget))
  const prefix = decoded.endsWith("\uFFFD") ? decoded.slice(0, -1) : decoded
  return { value: `${prefix}${marker}`, truncated: true }
}
