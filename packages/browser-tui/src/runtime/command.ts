import type { PythonExecutionOptions, PythonExecutionResult } from "./python-protocol"
import { boundPythonText, pythonLimits, pythonUtf8Bytes } from "./python-protocol"
import { selectPythonSnapshot } from "./python-snapshot"
import { searchRipgrepSnapshot, type RipgrepExecutor } from "./ripgrep"
import { normalizeWorkspacePath } from "./workspace"

export type BrowserCommandRequestV1 =
  | {
      version: 1
      command: "python"
      script: string
      args: string[]
    }
  | {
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
  command: BrowserCommandRequestV1["command"]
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
  executePython(options: PythonExecutionOptions): Promise<PythonExecutionResult>
  executeRipgrep: RipgrepExecutor
}

export class BrowserCommandInputError extends Error {
  readonly name = "BrowserCommandInputError"
}

export function parseBrowserCommandRequestV1(value: unknown): BrowserCommandRequestV1 {
  const input = requireRecord(value, "Browser command request must be a JSON object")
  if (input.version !== 1) throw new BrowserCommandInputError("Unsupported browser command version")
  if (input.command === "python") return parsePythonRequest(input)
  if (input.command === "rg") return parseRipgrepRequest(input)
  throw new BrowserCommandInputError("Browser command must be python or rg")
}

export function parseBrowserCommandResultV1(value: unknown): BrowserCommandResultV1 {
  const result = requireRecord(value, "Browser command returned an invalid result")
  requireKeys(result, ["version", "command", "exitCode", "stdout", "stderr", "truncated"])
  if (result.version !== 1 || (result.command !== "python" && result.command !== "rg"))
    throw new Error("Browser command returned an invalid result")
  if (!Number.isSafeInteger(result.exitCode) || Number(result.exitCode) < 0 || Number(result.exitCode) > 255)
    throw new Error("Browser command returned an invalid exit code")
  if (typeof result.stdout !== "string" || typeof result.stderr !== "string" || typeof result.truncated !== "boolean")
    throw new Error("Browser command returned invalid output")
  if (pythonUtf8Bytes(result.stdout) > 256 * 1024 || pythonUtf8Bytes(result.stderr) > 64 * 1024)
    throw new Error("Browser command returned oversized output")
  return {
    version: 1,
    command: result.command,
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
  if (input.command === "python") return executePythonFile(input, files, executors.executePython, signal)
  return executeRipgrep(input, files, executors.executeRipgrep, signal)
}

function parsePythonRequest(input: Record<string, unknown>): Extract<BrowserCommandRequestV1, { command: "python" }> {
  requireKeys(input, ["version", "command", "script", "args"])
  if (typeof input.script !== "string") throw new BrowserCommandInputError("Python script must be a workspace path")
  const script = commandPath(input.script)
  if (!script || !script.endsWith(".py")) throw new BrowserCommandInputError("Python command requires a .py workspace file")
  const args = stringArray(input.args, "Python arguments", 32)
  let aggregate = 0
  args.forEach((argument) => {
    const bytes = validString(argument, "Python argument", 4 * 1024, true)
    aggregate += bytes + 1
  })
  if (aggregate > 16 * 1024) throw new BrowserCommandInputError("Python arguments exceed 16 KiB in aggregate")
  if (pythonUtf8Bytes(pythonFileLauncher(script, args)) > pythonLimits.sourceBytes)
    throw new BrowserCommandInputError("Python command launcher exceeds the 64 KiB browser limit")
  return { version: 1, command: "python", script, args }
}

function parseRipgrepRequest(input: Record<string, unknown>): Extract<BrowserCommandRequestV1, { command: "rg" }> {
  requireKeys(input, ["version", "command", "pattern", "paths", "options"])
  if (typeof input.pattern !== "string") throw new BrowserCommandInputError("ripgrep pattern must be a string")
  validString(input.pattern, "ripgrep pattern", 4 * 1024, false)
  const paths = stringArray(input.paths, "ripgrep paths", 16).map(commandPath)
  if (new Set(paths).size !== paths.length) throw new BrowserCommandInputError("ripgrep paths must be unique")
  const pathBytes = paths.reduce((total, path) => total + pythonUtf8Bytes(path) + 1, 0)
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

async function executePythonFile(
  input: Extract<BrowserCommandRequestV1, { command: "python" }>,
  files: readonly BrowserCommandFile[],
  execute: BrowserCommandExecutors["executePython"],
  signal: AbortSignal,
): Promise<BrowserCommandResultV1> {
  const file = files.find((candidate) => candidate.path === input.script)
  if (!file) return commandFailure("python", 2, `Python script not found: ${input.script}`)
  if (file.binary) return commandFailure("python", 2, `Python script is not UTF-8 text: ${input.script}`)
  if (file.data.byteLength > pythonLimits.sourceBytes)
    return commandFailure("python", 2, `Python script exceeds 64 KiB: ${input.script}`)
  const snapshot = selectPythonSnapshot(files, file)
  try {
    const result = await execute({
      code: pythonFileLauncher(input.script, input.args),
      files: snapshot.files.map((candidate) => ({ path: candidate.path, data: candidate.data })),
      signal,
    })
    const stderr = commandStderr(result.ok ? result.stderr : result.stderr || result.error, snapshot.warning)
    if (result.ok)
      return {
        version: 1,
        command: "python",
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: stderr.value,
        truncated: result.truncated || stderr.truncated,
      }
    return {
      version: 1,
      command: "python",
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: stderr.value,
      truncated: result.truncated || stderr.truncated,
    }
  } catch (error) {
    if (signal.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error
    if (error instanceof Error && error.message.startsWith("Python execution exceeded"))
      return commandFailure("python", 124, error.message)
    throw error
  }
}

async function executeRipgrep(
  input: Extract<BrowserCommandRequestV1, { command: "rg" }>,
  files: readonly BrowserCommandFile[],
  execute: RipgrepExecutor,
  signal: AbortSignal,
): Promise<BrowserCommandResultV1> {
  const selected = selectRipgrepFiles(files, input.paths)
  if ("error" in selected) return commandFailure("rg", 2, selected.error)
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
      return commandFailure("rg", 124, error.message)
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

function pythonFileLauncher(script: string, args: readonly string[]) {
  const absolute = `/workspace/${script}`
  const directory = absolute.slice(0, absolute.lastIndexOf("/"))
  return [
    "import sys",
    `__opencode_file = ${JSON.stringify(absolute)}`,
    `__opencode_dir = ${JSON.stringify(directory)}`,
    "sys.argv.clear()",
    `sys.argv.extend(${JSON.stringify([absolute, ...args])})`,
    "if sys.path:",
    "    sys.path[0] = __opencode_dir",
    "else:",
    "    sys.path.append(__opencode_dir)",
    '__name__ = "__main__"',
    "__file__ = __opencode_file",
    "__package__ = None",
    "__cached__ = None",
    `with open(${JSON.stringify(script)}, "r") as __opencode_stream:`,
    "    __opencode_source = __opencode_stream.read()",
    'if __opencode_source.startswith("\\ufeff"):',
    "    __opencode_source = __opencode_source[1:]",
    'exec(compile(__opencode_source, __opencode_file, "exec"), globals())',
  ].join("\n")
}

function commandFailure(command: BrowserCommandResultV1["command"], exitCode: number, stderr: string) {
  return { version: 1 as const, command, exitCode, stdout: "", stderr, truncated: false }
}

function commandStderr(stderr: string, warning: string) {
  const combined = !warning ? stderr : !stderr ? warning : `${warning}\n${stderr}`
  return boundPythonText(combined, 64 * 1024)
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
  if (!Array.isArray(value) || Object.keys(value).length !== value.length || value.some((item) => typeof item !== "string"))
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
