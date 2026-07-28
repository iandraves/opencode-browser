export const wasiProtocolVersion = 1

export const wasiLimits = {
  maxArgs: 32,
  argumentBytes: 4 * 1024,
  aggregateArgumentBytes: 16 * 1024,
  maxEnv: 32,
  envKeyBytes: 128,
  envValueBytes: 4 * 1024,
  aggregateEnvBytes: 16 * 1024,
  stdinBytes: 256 * 1024,
  stdoutBytes: 256 * 1024,
  stderrBytes: 64 * 1024,
  maxFiles: 10_000,
  fileBytes: 2 * 1024 * 1024,
  aggregateFileBytes: 50 * 1024 * 1024,
  filePathBytes: 8192,
  aggregatePathBytes: 2 * 1024 * 1024,
  aggregatePathComponents: 100_000,
  aggregateDirectoryPathBytes: 8 * 1024 * 1024,
  errorBytes: 8 * 1024,
  startupTimeoutMs: 15_000,
  hardTimeoutMs: 15_000,
} as const

export const wasiModuleIDs = ["ripgrep", "smoke"] as const
export type WasiModuleID = (typeof wasiModuleIDs)[number]

export type WasiExecutionInput = {
  module: WasiModuleID
  args?: readonly string[]
  env?: Readonly<Record<string, string>>
  stdin?: Uint8Array
  files?: readonly { path: string; data: Uint8Array }[]
}

export type WasiExecutionOptions = WasiExecutionInput & {
  signal: AbortSignal
}

export type WasiExecutionResult = {
  exitCode: number
  stdout: string
  stderr: string
  truncated: boolean
}

export type WasiHostMessage = {
  version: typeof wasiProtocolVersion
  type: "execute"
  module: WasiModuleID
  args: string[]
  env: [string, string][]
  stdin: ArrayBuffer
  files: { path: string; data: ArrayBuffer }[]
}

export type WasiWorkerMessage =
  | { version: typeof wasiProtocolVersion; type: "ready" }
  | ({ version: typeof wasiProtocolVersion; type: "result" } & WasiExecutionResult)
  | { version: typeof wasiProtocolVersion; type: "fatal"; error: string }

export class WasiProtocolError extends Error {}

export function createWasiHostMessage(input: WasiExecutionInput): WasiHostMessage {
  if (!isWasiModuleID(input.module)) throw new WasiProtocolError("Unknown WASI module")
  const args = [...(input.args ?? [])]
  validateArgs(args)
  const env = Object.entries(input.env ?? {}).toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  validateEnv(env)
  const stdin = input.stdin ? Uint8Array.from(input.stdin) : new Uint8Array()
  if (stdin.byteLength > wasiLimits.stdinBytes) throw new WasiProtocolError("WASI stdin exceeds 256 KiB")
  const files = (input.files ?? [])
    .map((file) => ({ path: file.path, data: Uint8Array.from(file.data).buffer }))
    .toSorted((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
  validateFiles(files)
  return {
    version: wasiProtocolVersion,
    type: "execute",
    module: input.module,
    args,
    env,
    stdin: stdin.buffer,
    files,
  }
}

export function parseWasiHostMessage(value: unknown): WasiHostMessage {
  const message = requireRecord(value, "WASI host message")
  if (message.version !== wasiProtocolVersion) throw new WasiProtocolError("Unsupported WASI protocol version")
  if (message.type !== "execute") throw new WasiProtocolError("Unknown WASI host message")
  requireKeys(message, ["version", "type", "module", "args", "env", "stdin", "files"])
  if (!isWasiModuleID(message.module)) throw new WasiProtocolError("Unknown WASI module")
  if (!Array.isArray(message.args)) throw new WasiProtocolError("Invalid WASI arguments")
  validateArgs(message.args)
  if (!Array.isArray(message.env)) throw new WasiProtocolError("Invalid WASI environment")
  validateEnv(message.env)
  if (!(message.stdin instanceof ArrayBuffer)) throw new WasiProtocolError("Invalid WASI stdin")
  if (message.stdin.byteLength > wasiLimits.stdinBytes) throw new WasiProtocolError("WASI stdin exceeds 256 KiB")
  if (!Array.isArray(message.files)) throw new WasiProtocolError("Invalid WASI workspace files")
  validateFiles(message.files)
  return {
    version: wasiProtocolVersion,
    type: "execute",
    module: message.module,
    args: [...message.args],
    env: message.env.map((entry) => [...entry]),
    stdin: message.stdin,
    files: message.files.map((file) => ({ path: file.path, data: file.data })),
  }
}

export function parseWasiWorkerMessage(value: unknown): WasiWorkerMessage {
  const message = requireRecord(value, "WASI worker message")
  if (message.version !== wasiProtocolVersion) throw new WasiProtocolError("Unsupported WASI protocol version")
  if (message.type === "ready") {
    requireKeys(message, ["version", "type"])
    return { version: wasiProtocolVersion, type: "ready" }
  }
  if (message.type === "fatal") {
    requireKeys(message, ["version", "type", "error"])
    if (typeof message.error !== "string" || wasiUtf8Bytes(message.error) > wasiLimits.errorBytes)
      throw new WasiProtocolError("Invalid WASI worker error")
    return { version: wasiProtocolVersion, type: "fatal", error: message.error }
  }
  if (message.type !== "result") throw new WasiProtocolError("Unknown WASI worker message")
  requireKeys(message, ["version", "type", "exitCode", "stdout", "stderr", "truncated"])
  return { version: wasiProtocolVersion, type: "result", ...parseWasiExecutionResult(message) }
}

export function parseWasiExecutionResult(value: unknown): WasiExecutionResult {
  const result = requireRecord(value, "WASI execution result")
  if (!Number.isSafeInteger(result.exitCode) || Number(result.exitCode) < 0 || Number(result.exitCode) > 0xffff_ffff)
    throw new WasiProtocolError("Invalid WASI exit code")
  if (typeof result.stdout !== "string" || wasiUtf8Bytes(result.stdout) > wasiLimits.stdoutBytes)
    throw new WasiProtocolError("Invalid WASI stdout")
  if (typeof result.stderr !== "string" || wasiUtf8Bytes(result.stderr) > wasiLimits.stderrBytes)
    throw new WasiProtocolError("Invalid WASI stderr")
  if (typeof result.truncated !== "boolean") throw new WasiProtocolError("Invalid WASI truncation status")
  return { exitCode: Number(result.exitCode), stdout: result.stdout, stderr: result.stderr, truncated: result.truncated }
}

export function boundWasiError(value: string) {
  const bytes = new TextEncoder().encode(value)
  if (bytes.byteLength <= wasiLimits.errorBytes) return value
  const marker = "\n... error truncated ..."
  const decoded = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    bytes.slice(0, wasiLimits.errorBytes - wasiUtf8Bytes(marker)),
  )
  return `${decoded.endsWith("\uFFFD") ? decoded.slice(0, -1) : decoded}${marker}`
}

export function wasiUtf8Bytes(value: string) {
  return new TextEncoder().encode(value).byteLength
}

function isWasiModuleID(value: unknown): value is WasiModuleID {
  return typeof value === "string" && wasiModuleIDs.some((module) => module === value)
}

function validateArgs(value: unknown[]): asserts value is string[] {
  if (value.length > wasiLimits.maxArgs) throw new WasiProtocolError("WASI accepts at most 32 arguments")
  const bytes = Array.from(value).reduce<number>((total, argument) => {
    if (typeof argument !== "string" || argument.includes("\0"))
      throw new WasiProtocolError("Invalid WASI argument")
    const size = wasiUtf8Bytes(argument)
    if (size > wasiLimits.argumentBytes) throw new WasiProtocolError("WASI argument exceeds 4 KiB")
    return total + size + 1
  }, 0)
  if (bytes > wasiLimits.aggregateArgumentBytes)
    throw new WasiProtocolError("WASI arguments exceed 16 KiB in aggregate")
}

function validateEnv(value: unknown[]): asserts value is [string, string][] {
  if (value.length > wasiLimits.maxEnv) throw new WasiProtocolError("WASI accepts at most 32 environment entries")
  let previous: string | undefined
  const bytes = Array.from(value).reduce<number>((total, item) => {
    if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== "string" || typeof item[1] !== "string")
      throw new WasiProtocolError("Invalid WASI environment entry")
    const [key, entry] = item
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new WasiProtocolError("Invalid WASI environment key")
    if (entry.includes("\0")) throw new WasiProtocolError("Invalid WASI environment value")
    const keyBytes = wasiUtf8Bytes(key)
    const valueBytes = wasiUtf8Bytes(entry)
    if (keyBytes > wasiLimits.envKeyBytes) throw new WasiProtocolError("WASI environment key exceeds 128 bytes")
    if (valueBytes > wasiLimits.envValueBytes) throw new WasiProtocolError("WASI environment value exceeds 4 KiB")
    if (previous !== undefined && key <= previous)
      throw new WasiProtocolError("WASI environment entries must be unique and sorted")
    previous = key
    return total + keyBytes + valueBytes + 2
  }, 0)
  if (bytes > wasiLimits.aggregateEnvBytes)
    throw new WasiProtocolError("WASI environment exceeds 16 KiB in aggregate")
}

function validateFiles(value: unknown[]): asserts value is { path: string; data: ArrayBuffer }[] {
  if (value.length > wasiLimits.maxFiles) throw new WasiProtocolError("WASI accepts at most 10,000 workspace files")
  let previous: string | undefined
  let pathBytes = 0
  let pathComponents = 0
  let directoryPathBytes = 0
  const bytes = Array.from(value).reduce<number>((total, input) => {
    const file = requireRecord(input, "WASI workspace file")
    requireKeys(file, ["path", "data"])
    if (typeof file.path !== "string" || !(file.data instanceof ArrayBuffer))
      throw new WasiProtocolError("Invalid WASI workspace file")
    const path = validWorkspacePath(file.path)
    pathBytes += path.bytes
    pathComponents += path.components
    directoryPathBytes += path.directoryBytes
    if (
      pathBytes > wasiLimits.aggregatePathBytes ||
      pathComponents > wasiLimits.aggregatePathComponents ||
      directoryPathBytes > wasiLimits.aggregateDirectoryPathBytes
    )
      throw new WasiProtocolError("WASI workspace paths exceed the aggregate browser limit")
    if (file.data.byteLength > wasiLimits.fileBytes)
      throw new WasiProtocolError(`WASI workspace file exceeds 2 MiB: ${path.value}`)
    if (previous !== undefined && path.value <= previous)
      throw new WasiProtocolError("WASI workspace files must be unique and sorted")
    previous = path.value
    const next = total + file.data.byteLength
    if (next > wasiLimits.aggregateFileBytes)
      throw new WasiProtocolError("WASI workspace files exceed 50 MiB in aggregate")
    return next
  }, 0)
  if (bytes > wasiLimits.aggregateFileBytes)
    throw new WasiProtocolError("WASI workspace files exceed 50 MiB in aggregate")
}

function validWorkspacePath(value: string) {
  const encoded = new TextEncoder().encode(value)
  if (
    !value ||
    value.startsWith("/") ||
    value.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(value) ||
    value.split("/").some((part) => !part || part === "." || part === "..") ||
    encoded.byteLength > wasiLimits.filePathBytes
  )
    throw new WasiProtocolError("Invalid WASI workspace file path")
  if (new TextDecoder("utf-8", { ignoreBOM: true }).decode(encoded) !== value)
    throw new WasiProtocolError("Invalid WASI workspace file path")
  let components = 1
  const directoryBytes = encoded.reduce((total, byte, index) => {
    if (byte !== 0x2f) return total
    components += 1
    return total + index + 11
  }, 0)
  return { value, bytes: encoded.byteLength, components, directoryBytes }
}

function requireRecord(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new WasiProtocolError(`Invalid ${name}`)
  return value as Record<string, unknown>
}

function requireKeys(value: Record<string, unknown>, expected: string[]) {
  const actual = Object.keys(value).toSorted()
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected.toSorted()[index]))
    throw new WasiProtocolError("WASI protocol message has unexpected fields")
}
