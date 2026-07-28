export const pythonProtocolVersion = 1

export const pythonLimits = {
  sourceBytes: 64 * 1024,
  outputBytes: 64 * 1024,
  errorBytes: 8 * 1024,
  maxFiles: 10_000,
  fileBytes: 2 * 1024 * 1024,
  aggregateFileBytes: 50 * 1024 * 1024,
  filePathBytes: 8192,
  aggregatePathBytes: 2 * 1024 * 1024,
  aggregatePathComponents: 100_000,
  aggregateDirectoryPathBytes: 8 * 1024 * 1024,
  startupTimeoutMs: 15_000,
  preparationTimeoutMs: 15_000,
  hardTimeoutMs: 4_000,
  pystackWords: 2048,
  heapBytes: 8 * 1024 * 1024,
} as const

export type PythonExecutionInput = {
  code: string
  files?: readonly { path: string; data: Uint8Array }[]
}

export type PythonExecutionOptions = PythonExecutionInput & {
  signal: AbortSignal
}

export type PythonExecutionResult =
  | { ok: true; exitCode: number; stdout: string; stderr: string; truncated: boolean }
  | { ok: false; exitCode: number; error: string; stdout: string; stderr: string; truncated: boolean }

export type PythonHostMessage = {
  version: typeof pythonProtocolVersion
  type: "execute"
  code: string
  files: { path: string; data: ArrayBuffer }[]
}

export type PythonWorkerMessage =
  | { version: typeof pythonProtocolVersion; type: "ready" }
  | { version: typeof pythonProtocolVersion; type: "running" }
  | ({ version: typeof pythonProtocolVersion; type: "result" } & PythonExecutionResult)
  | { version: typeof pythonProtocolVersion; type: "fatal"; error: string }

export class PythonProtocolError extends Error {}

export function createPythonHostMessage(input: PythonExecutionInput): PythonHostMessage {
  validateCode(input.code)
  const files = (input.files ?? [])
    .map((file) => ({ path: file.path, data: Uint8Array.from(file.data).buffer }))
    .toSorted((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
  validateFiles(files)
  return { version: pythonProtocolVersion, type: "execute", code: input.code, files }
}

export function parsePythonHostMessage(value: unknown): PythonHostMessage {
  const message = requireRecord(value, "Python host message")
  if (message.version !== pythonProtocolVersion) throw new PythonProtocolError("Unsupported Python protocol version")
  if (message.type !== "execute") throw new PythonProtocolError("Unknown Python host message")
  requireKeys(message, ["version", "type", "code", "files"])
  validateCode(message.code)
  if (!Array.isArray(message.files) || Object.keys(message.files).length !== message.files.length)
    throw new PythonProtocolError("Invalid Python workspace files")
  const files = Array.from(message.files)
  validateFiles(files)
  return {
    version: pythonProtocolVersion,
    type: "execute",
    code: message.code,
    files: files.map((file) => ({ path: file.path, data: file.data })),
  }
}

export function parsePythonWorkerMessage(value: unknown): PythonWorkerMessage {
  const message = requireRecord(value, "Python worker message")
  if (message.version !== pythonProtocolVersion) throw new PythonProtocolError("Unsupported Python protocol version")
  if (message.type === "ready" || message.type === "running") {
    requireKeys(message, ["version", "type"])
    return { version: pythonProtocolVersion, type: message.type }
  }
  if (message.type === "fatal") {
    requireKeys(message, ["version", "type", "error"])
    if (typeof message.error !== "string" || pythonUtf8Bytes(message.error) > pythonLimits.errorBytes)
      throw new PythonProtocolError("Invalid Python worker error")
    return { version: pythonProtocolVersion, type: "fatal", error: message.error }
  }
  if (message.type !== "result") throw new PythonProtocolError("Unknown Python worker message")
  if (message.ok === true) {
    requireKeys(message, ["version", "type", "ok", "exitCode", "stdout", "stderr", "truncated"])
    const result = parseOutput(message)
    return { version: pythonProtocolVersion, type: "result", ok: true, ...result }
  }
  if (message.ok !== false) throw new PythonProtocolError("Invalid Python result status")
  requireKeys(message, ["version", "type", "ok", "exitCode", "error", "stdout", "stderr", "truncated"])
  if (typeof message.error !== "string" || pythonUtf8Bytes(message.error) > pythonLimits.errorBytes)
    throw new PythonProtocolError("Invalid Python execution error")
  return {
    version: pythonProtocolVersion,
    type: "result",
    ok: false,
    error: message.error,
    ...parseOutput(message),
  }
}

export function boundPythonError(value: string) {
  return boundPythonText(value, pythonLimits.errorBytes, "\n... error truncated ...").value
}

export function boundPythonText(value: string, maximum = pythonLimits.outputBytes, marker = "\n... output truncated ...") {
  const bytes = new TextEncoder().encode(value)
  if (bytes.byteLength <= maximum) return { value, truncated: false }
  const budget = Math.max(0, maximum - pythonUtf8Bytes(marker))
  const decoded = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.slice(0, budget))
  return { value: `${decoded.endsWith("\uFFFD") ? decoded.slice(0, -1) : decoded}${marker}`, truncated: true }
}

export function pythonUtf8Bytes(value: string) {
  return new TextEncoder().encode(value).byteLength
}

export function normalizePythonOutputByte(value: number) {
  if (!Number.isInteger(value) || value < -128 || value > 255)
    throw new PythonProtocolError("Invalid Python output byte")
  return value & 0xff
}

function parseOutput(value: Record<string, unknown>) {
  if (!Number.isSafeInteger(value.exitCode) || Number(value.exitCode) < 0 || Number(value.exitCode) > 255)
    throw new PythonProtocolError("Invalid Python exit code")
  if (typeof value.stdout !== "string" || typeof value.stderr !== "string" || typeof value.truncated !== "boolean")
    throw new PythonProtocolError("Invalid Python output")
  if (pythonUtf8Bytes(value.stdout) + pythonUtf8Bytes(value.stderr) > pythonLimits.outputBytes)
    throw new PythonProtocolError("Python output exceeds 64 KiB")
  return { exitCode: Number(value.exitCode), stdout: value.stdout, stderr: value.stderr, truncated: value.truncated }
}

function validateCode(value: unknown): asserts value is string {
  if (typeof value !== "string" || value.includes("\0")) throw new PythonProtocolError("Invalid Python source")
  const encoded = new TextEncoder().encode(value)
  if (new TextDecoder("utf-8", { ignoreBOM: true }).decode(encoded) !== value)
    throw new PythonProtocolError("Invalid Python source")
  if (encoded.byteLength > pythonLimits.sourceBytes) throw new PythonProtocolError("Python source exceeds 64 KiB")
}

function validateFiles(value: unknown[]): asserts value is { path: string; data: ArrayBuffer }[] {
  if (value.length > pythonLimits.maxFiles) throw new PythonProtocolError("Python accepts at most 10,000 workspace files")
  let previous: string | undefined
  type PathNode = { file: boolean; children: Map<string, PathNode> }
  const root: PathNode = { file: false, children: new Map() }
  let pathBytes = 0
  let pathComponents = 0
  let directoryPathBytes = 0
  const bytes = Array.from(value).reduce<number>((total, input) => {
    const file = requireRecord(input, "Python workspace file")
    requireKeys(file, ["path", "data"])
    if (typeof file.path !== "string" || !(file.data instanceof ArrayBuffer))
      throw new PythonProtocolError("Invalid Python workspace file")
    const path = validWorkspacePath(file.path)
    pathBytes += path.bytes
    pathComponents += path.parts.length
    if (pathBytes > pythonLimits.aggregatePathBytes || pathComponents > pythonLimits.aggregatePathComponents)
      throw new PythonProtocolError("Python workspace paths exceed the aggregate browser limit")
    let prefixBytes = 0
    for (let index = 0; index < path.parts.length - 1; index++) {
      prefixBytes += pythonUtf8Bytes(path.parts[index]!) + (index ? 1 : 0)
      directoryPathBytes += prefixBytes + 11
      if (directoryPathBytes > pythonLimits.aggregateDirectoryPathBytes)
        throw new PythonProtocolError("Python workspace directory paths exceed the aggregate browser limit")
    }
    if (file.data.byteLength > pythonLimits.fileBytes)
      throw new PythonProtocolError(`Python workspace file exceeds 2 MiB: ${path.value}`)
    if (previous !== undefined && path.value <= previous)
      throw new PythonProtocolError("Python workspace files must be unique and sorted")
    let node = root
    for (const part of path.parts) {
      if (node.file) throw new PythonProtocolError(`Python workspace path conflicts with a file: ${path.value}`)
      const child = node.children.get(part) ?? { file: false, children: new Map() }
      node.children.set(part, child)
      node = child
    }
    node.file = true
    previous = path.value
    const next = total + file.data.byteLength
    if (next > pythonLimits.aggregateFileBytes)
      throw new PythonProtocolError("Python workspace files exceed 50 MiB in aggregate")
    return next
  }, 0)
  if (bytes > pythonLimits.aggregateFileBytes)
    throw new PythonProtocolError("Python workspace files exceed 50 MiB in aggregate")
}

function validWorkspacePath(value: string) {
  if (
    !value ||
    value.startsWith("/") ||
    value.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(value) ||
    value.split("/").some((part) => !part || part === "." || part === "..") ||
    pythonUtf8Bytes(value) > pythonLimits.filePathBytes
  )
    throw new PythonProtocolError("Invalid Python workspace file path")
  const encoded = new TextEncoder().encode(value)
  if (new TextDecoder("utf-8", { ignoreBOM: true }).decode(encoded) !== value)
    throw new PythonProtocolError("Invalid Python workspace file path")
  return { value, parts: value.split("/"), bytes: encoded.byteLength }
}

function requireRecord(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PythonProtocolError(`Invalid ${name}`)
  return value as Record<string, unknown>
}

function requireKeys(value: Record<string, unknown>, expected: string[]) {
  const actual = Object.keys(value).toSorted()
  const keys = expected.toSorted()
  if (actual.length !== keys.length || actual.some((key, index) => key !== keys[index]))
    throw new PythonProtocolError("Python protocol message has unexpected fields")
}
