import { searchRipgrepSnapshot, type RipgrepExecutor } from "./ripgrep"
import { wasiLimits, wasiUtf8Bytes } from "./wasi-protocol"
import { normalizeWorkspacePath } from "./workspace"

export type BrowserCommandRequestV1 = {
  version: 1
  command: "rg"
  pattern: string
  paths: string[]
  options: {
    caseMode: "sensitive" | "insensitive" | "smart"
    fixedStrings: boolean
    wordRegexp: boolean
    lineRegexp: boolean
    maxCount: number | null
  }
}

export type BrowserCommandResultV1 = {
  version: 1
  command: "rg"
  exitCode: number
  stdout: string
  stderr: string
  truncated: boolean
}

export type BrowserCommandFile = {
  path: string
  data: Uint8Array
  binary: boolean
}

export type BrowserCommandExecutors = {
  executeRipgrep: RipgrepExecutor
}

export class BrowserCommandInputError extends Error {
  readonly name = "BrowserCommandInputError"
}

export function parseBrowserCommandRequestV1(value: unknown): BrowserCommandRequestV1 {
  const input = requireRecord(value, "Browser command request must be a JSON object")
  if (input.version !== 1) throw new BrowserCommandInputError("Unsupported browser command version")
  if (input.command === "rg") return parseRipgrepRequest(input)
  throw new BrowserCommandInputError("Browser command must be rg")
}

export function parseBrowserCommandResultV1(value: unknown): BrowserCommandResultV1 {
  const result = requireRecord(value, "Browser command returned an invalid result")
  requireKeys(result, ["version", "command", "exitCode", "stdout", "stderr", "truncated"])
  if (result.version !== 1 || result.command !== "rg") throw new Error("Browser command returned an invalid result")
  if (!Number.isSafeInteger(result.exitCode) || Number(result.exitCode) < 0 || Number(result.exitCode) > 255)
    throw new Error("Browser command returned an invalid exit code")
  if (typeof result.stdout !== "string" || typeof result.stderr !== "string" || typeof result.truncated !== "boolean")
    throw new Error("Browser command returned invalid output")
  if (wasiUtf8Bytes(result.stdout) > wasiLimits.stdoutBytes || wasiUtf8Bytes(result.stderr) > wasiLimits.stderrBytes)
    throw new Error("Browser command returned oversized output")
  return {
    version: 1,
    command: "rg",
    exitCode: Number(result.exitCode),
    stdout: result.stdout,
    stderr: result.stderr,
    truncated: result.truncated,
  }
}

export async function executeBrowserCommandV1(
  value: unknown,
  files: readonly BrowserCommandFile[],
  executors: BrowserCommandExecutors,
  signal: AbortSignal,
): Promise<BrowserCommandResultV1> {
  const input = parseBrowserCommandRequestV1(value)
  if (signal.aborted) throw new DOMException("The operation was aborted", "AbortError")
  return executeRipgrep(input, files, executors.executeRipgrep, signal)
}

function parseRipgrepRequest(input: Record<string, unknown>): BrowserCommandRequestV1 {
  requireKeys(input, ["version", "command", "pattern", "paths", "options"])
  if (typeof input.pattern !== "string") throw new BrowserCommandInputError("ripgrep pattern must be a string")
  validString(input.pattern, "ripgrep pattern", 4 * 1024, false)
  const paths = stringArray(input.paths, "ripgrep paths", 16).map(commandPath)
  if (new Set(paths).size !== paths.length) throw new BrowserCommandInputError("ripgrep paths must be unique")
  const pathBytes = paths.reduce((total, path) => total + wasiUtf8Bytes(path) + 1, 0)
  if (pathBytes > 16 * 1024) throw new BrowserCommandInputError("ripgrep paths exceed 16 KiB in aggregate")
  const options = requireRecord(input.options, "ripgrep options must be a JSON object")
  requireKeys(options, ["caseMode", "fixedStrings", "wordRegexp", "lineRegexp", "maxCount"])
  if (typeof options.caseMode !== "string" || !new Set(["sensitive", "insensitive", "smart"]).has(options.caseMode))
    throw new BrowserCommandInputError("ripgrep case mode is invalid")
  if (
    typeof options.fixedStrings !== "boolean" ||
    typeof options.wordRegexp !== "boolean" ||
    typeof options.lineRegexp !== "boolean"
  )
    throw new BrowserCommandInputError("ripgrep options are invalid")
  if (options.wordRegexp && options.lineRegexp)
    throw new BrowserCommandInputError("ripgrep cannot combine word and line matching")
  if (
    options.maxCount !== null &&
    (!Number.isSafeInteger(options.maxCount) || Number(options.maxCount) < 1 || Number(options.maxCount) > 2000)
  )
    throw new BrowserCommandInputError("ripgrep max count must be between 1 and 2000")
  return {
    version: 1,
    command: "rg",
    pattern: input.pattern,
    paths,
    options: {
      caseMode: options.caseMode as "sensitive" | "insensitive" | "smart",
      fixedStrings: options.fixedStrings,
      wordRegexp: options.wordRegexp,
      lineRegexp: options.lineRegexp,
      maxCount: options.maxCount === null ? null : Number(options.maxCount),
    },
  }
}

async function executeRipgrep(
  input: BrowserCommandRequestV1,
  files: readonly BrowserCommandFile[],
  execute: RipgrepExecutor,
  signal: AbortSignal,
): Promise<BrowserCommandResultV1> {
  const selected = selectRipgrepFiles(files, input.paths)
  if ("error" in selected) return commandFailure(2, selected.error)
  try {
    const result = await searchRipgrepSnapshot({
      pattern: input.pattern,
      files: selected.files.filter((file) => !file.binary),
      flags: [
        input.options.caseMode === "insensitive"
          ? "--ignore-case"
          : input.options.caseMode === "smart"
            ? "--smart-case"
            : "--case-sensitive",
        ...(input.options.fixedStrings ? ["--fixed-strings"] : []),
        ...(input.options.wordRegexp ? ["--word-regexp"] : []),
        ...(input.options.lineRegexp ? ["--line-regexp"] : []),
      ],
      ...(input.options.maxCount ? { maxCount: input.options.maxCount } : {}),
      signal,
      execute,
    })
    const warning = result.omitted
      ? `ripgrep snapshot omitted ${result.omitted} unsupported or over-limit workspace file${result.omitted === 1 ? "" : "s"}.`
      : ""
    const stderr = commandStderr(result.stderr, warning)
    return {
      version: 1,
      command: "rg",
      exitCode: result.exitCode,
      stdout: result.lines.length ? `${result.lines.join("\n")}\n` : "",
      stderr: stderr.value,
      truncated: result.truncated || stderr.truncated,
    }
  } catch (error) {
    if (signal.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error
    if (error instanceof Error && error.message.startsWith("WASI execution exceeded"))
      return commandFailure(124, error.message)
    throw error
  }
}

function selectRipgrepFiles(
  files: readonly BrowserCommandFile[],
  paths: readonly string[],
): { files: BrowserCommandFile[] } | { error: string } {
  if (!paths.length) return { files: [...files] }
  const selected = new Set<string>()
  for (const path of paths) {
    if (!path) {
      files.forEach((file) => selected.add(file.path))
      continue
    }
    const matches = files.filter((file) => file.path === path || file.path.startsWith(`${path}/`))
    if (!matches.length) return { error: `ripgrep path not found: ${path}` }
    matches.forEach((file) => selected.add(file.path))
  }
  return { files: files.filter((file) => selected.has(file.path)) }
}

function commandFailure(exitCode: number, stderr: string): BrowserCommandResultV1 {
  return { version: 1, command: "rg", exitCode, stdout: "", stderr, truncated: false }
}

function commandStderr(stderr: string, warning: string) {
  const combined = !warning ? stderr : !stderr ? warning : `${warning}\n${stderr}`
  const bytes = new TextEncoder().encode(combined)
  if (bytes.byteLength <= wasiLimits.stderrBytes) return { value: combined, truncated: false }
  const marker = "\n... output truncated ..."
  const decoded = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    bytes.slice(0, wasiLimits.stderrBytes - wasiUtf8Bytes(marker)),
  )
  return { value: `${decoded.endsWith("\uFFFD") ? decoded.slice(0, -1) : decoded}${marker}`, truncated: true }
}

function commandPath(value: string) {
  try {
    validString(value, "Browser command path", 8 * 1024, true)
    return normalizeWorkspacePath(value)
  } catch (error) {
    throw new BrowserCommandInputError(error instanceof Error ? error.message : String(error))
  }
}

function stringArray(value: unknown, name: string, maximum: number) {
  if (
    !Array.isArray(value) ||
    Object.keys(value).length !== value.length ||
    value.some((item) => typeof item !== "string")
  )
    throw new BrowserCommandInputError(`${name} must be a string array`)
  if (value.length > maximum) throw new BrowserCommandInputError(`${name} accepts at most ${maximum} entries`)
  return [...value] as string[]
}

function validString(value: string, name: string, maximum: number, empty: boolean) {
  if ((!empty && !value) || value.includes("\0")) throw new BrowserCommandInputError(`${name} is invalid`)
  const bytes = new TextEncoder().encode(value)
  if (new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) !== value)
    throw new BrowserCommandInputError(`${name} contains invalid Unicode`)
  if (bytes.byteLength > maximum) throw new BrowserCommandInputError(`${name} exceeds ${maximum / 1024} KiB`)
  return bytes.byteLength
}

function requireRecord(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new BrowserCommandInputError(message)
  return value as Record<string, unknown>
}

function requireKeys(value: Record<string, unknown>, expected: string[]) {
  const actual = Object.keys(value).toSorted()
  const keys = expected.toSorted()
  if (actual.length !== keys.length || actual.some((key, index) => key !== keys[index]))
    throw new BrowserCommandInputError("Browser command request has unexpected fields")
}
