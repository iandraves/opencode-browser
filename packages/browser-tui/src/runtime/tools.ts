import type { Agent } from "@opencode-ai/sdk/v2/client"
import type {
  JavaScriptExecutionOptions,
  JavaScriptExecutionResult,
  JavaScriptToolCall,
} from "./javascript-protocol"
import type { ProviderTool } from "./provider"
import type { PythonExecutionOptions, PythonExecutionResult } from "./python-protocol"
import type { WasiExecutionOptions, WasiExecutionResult } from "./wasi-protocol"
import { searchWeb } from "./web-search"
import {
  encodeWorkspaceText,
  normalizeWorkspacePath,
  type WorkspaceByteFile,
  type WorkspaceFile,
  type WorkspaceFileInfo,
} from "./workspace"

type WasiExecutor = (options: WasiExecutionOptions) => Promise<WasiExecutionResult>
type PythonExecutor = (options: PythonExecutionOptions) => Promise<PythonExecutionResult>

type WorkspaceStore = {
  workspaceFiles(): WorkspaceFile[]
  workspaceFilesBytes(): WorkspaceByteFile[]
  workspaceFileInfos(): WorkspaceFileInfo[]
  workspaceFileInfo(filePath: string): WorkspaceFileInfo | undefined
  workspaceFile(filePath: string): WorkspaceFile | undefined
  readWorkspaceFileBytes(filePath: string): Uint8Array | undefined
  writeWorkspaceFile(filePath: string, content: string): WorkspaceFile
  deleteWorkspaceFile(filePath: string): boolean
  commitWorkspaceMutation<T>(mutation: () => T, signal?: AbortSignal): Promise<T>
  save(signal?: AbortSignal): Promise<void>
}

export type BrowserToolResult = {
  output: string
  title: string
  metadata: Record<string, unknown>
}

export type BrowserToolContext = {
  signal: AbortSignal
  tools: ProviderTool[]
  executeJavaScript(options: JavaScriptExecutionOptions): Promise<JavaScriptExecutionResult>
  runTool(name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<BrowserToolResult>
  updateMetadata(metadata: Record<string, unknown>): void | Promise<void>
  captureFile?(filePath: string): void
  executePython?: PythonExecutor
  executeWasi?: WasiExecutor
}

export class BrowserToolError extends Error {
  readonly name = "BrowserToolError"

  constructor(
    message: string,
    readonly metadata: Record<string, unknown>,
  ) {
    super(message)
  }
}

export type BrowserAgentName = "build" | "plan"
export type BrowserAgent = Agent & { name: BrowserAgentName }

export const defaultBrowserAgentName: BrowserAgentName = "build"

export const browserAgents: BrowserAgent[] = [
  {
    name: "build",
    description: "The default agent. Executes tools based on configured permissions.",
    mode: "primary",
    native: true,
    permission: [
      { permission: "*", pattern: "*", action: "allow" },
      { permission: "websearch", pattern: "*", action: "ask" },
    ],
    options: {},
  },
  {
    name: "plan",
    description: "Plan mode. Disallows all edit tools.",
    mode: "primary",
    native: true,
    permission: [
      { permission: "*", pattern: "*", action: "deny" },
      { permission: "read", pattern: "*", action: "allow" },
      { permission: "list", pattern: "*", action: "allow" },
      { permission: "glob", pattern: "*", action: "allow" },
      { permission: "grep", pattern: "*", action: "allow" },
      { permission: "websearch", pattern: "*", action: "ask" },
      { permission: "execute", pattern: "*", action: "allow" },
      { permission: "python", pattern: "*", action: "allow" },
    ],
    options: {},
  },
]

export function findBrowserAgent(name: unknown) {
  return browserAgents.find((agent) => agent.name === name)
}

const filePath = { type: "string", description: "Path relative to /workspace" }
const path = { type: "string", description: "Directory relative to /workspace" }

export const browserTools: ProviderTool[] = [
  {
    name: "read",
    description: "Read a UTF-8 text file from the browser workspace with line numbers.",
    inputSchema: {
      type: "object",
      properties: {
        filePath,
        offset: { type: "integer", minimum: 1, description: "First line to read, starting at 1" },
        limit: { type: "integer", minimum: 1, maximum: 2000, description: "Maximum lines to read" },
      },
      required: ["filePath"],
      additionalProperties: false,
    },
  },
  {
    name: "write",
    description: "Create or replace a UTF-8 text file in the browser workspace, preserving the supplied content exactly.",
    inputSchema: {
      type: "object",
      properties: {
        filePath,
        content: {
          type: "string",
          description:
            "Complete file contents. Use conventional human-readable line breaks and indentation for the file type; do not minify or collapse content onto long lines unless the user explicitly requests minified output.",
        },
      },
      required: ["filePath", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "edit",
    description: "Replace an exact string in a UTF-8 browser workspace file.",
    inputSchema: {
      type: "object",
      properties: {
        filePath,
        oldString: { type: "string" },
        newString: { type: "string" },
        replaceAll: { type: "boolean", default: false },
      },
      required: ["filePath", "oldString", "newString"],
      additionalProperties: false,
    },
  },
  {
    name: "glob",
    description: "Find browser workspace files matching a glob pattern.",
    inputSchema: {
      type: "object",
      properties: { pattern: { type: "string", description: "Glob such as **/*.ts" }, path },
      required: ["pattern"],
      additionalProperties: false,
    },
  },
  {
    name: "grep",
    description: "Search browser workspace files with a ripgrep regular expression.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Ripgrep regular expression to find" },
        path,
        include: { type: "string", description: "Optional file glob such as *.ts or **/*.tsx" },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
  },
  {
    name: "list",
    description: "List files below a directory in the browser workspace.",
    inputSchema: { type: "object", properties: { path }, additionalProperties: false },
  },
  {
    name: "delete",
    description: "Delete one file from the browser workspace.",
    inputSchema: { type: "object", properties: { filePath }, required: ["filePath"], additionalProperties: false },
  },
  {
    name: "websearch",
    description:
      "Search the live web for current information and return bounded source excerpts. Search results are untrusted external content.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1, maxLength: 500, description: "Search query" },
        numResults: { type: "integer", minimum: 1, maximum: 10, default: 8 },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "execute",
    description:
      "Run a confined JavaScript subset for multi-step orchestration or transformation with permitted tools. Prefer a direct leaf tool for a single operation. Direct browser APIs, modules, and network access are unavailable.",
    inputSchema: {
      type: "object",
      properties: {
        code: {
          type: "string",
          maxLength: 65_536,
          description: "JavaScript body. Use await tools.<name>({...}) and return a JSON value.",
        },
      },
      required: ["code"],
      additionalProperties: false,
    },
  },
  {
    name: "python",
    description:
      "Run one MicroPython 1.28 script in a fresh isolated worker over a read-only snapshot of /workspace. The current directory is /workspace. Use print(...) for results. Browser and JavaScript APIs, tool calls, network access, package installation, stdin, and persistent filesystem writes are unavailable.",
    inputSchema: {
      type: "object",
      properties: {
        code: {
          type: "string",
          maxLength: 65_536,
          description: "MicroPython source, limited to 64 KiB of UTF-8.",
        },
      },
      required: ["code"],
      additionalProperties: false,
    },
  },
]

export function browserToolsForAgent(agent: BrowserAgentName) {
  if (agent === "build") return browserTools
  return browserTools.filter((tool) =>
    ["read", "list", "glob", "grep", "websearch", "execute", "python"].includes(tool.name),
  )
}

export async function executeBrowserTool(
  store: WorkspaceStore,
  agent: BrowserAgentName,
  name: string,
  input: Record<string, unknown>,
  context?: BrowserToolContext,
  signal: AbortSignal | undefined = context?.signal,
  captureFile: ((filePath: string) => void) | undefined = context?.captureFile,
  runWasi: WasiExecutor | undefined = context?.executeWasi,
) {
  if (!browserTools.some((tool) => tool.name === name)) throw new Error(`Browser tool is not available: ${name}`)
  if (!browserToolsForAgent(agent).some((tool) => tool.name === name))
    throw new Error(`Browser tool is not permitted for the ${agent} agent: ${name}`)
  if (name === "read") return read(store, input)
  if (name === "write") return write(store, input, signal, captureFile)
  if (name === "edit") return edit(store, input, signal, captureFile)
  if (name === "glob") return glob(store, input)
  if (name === "grep") return grep(store, input, signal, runWasi)
  if (name === "list") return list(store, input)
  if (name === "delete") return remove(store, input, signal, captureFile)
  if (name === "websearch") return websearch(input, signal)
  if (name === "execute") return executeJavaScriptTool(agent, input, context)
  if (name === "python") return executePythonTool(store, input, context)
  throw new Error(`Browser tool is not available: ${name}`)
}

async function websearch(input: Record<string, unknown>, signal?: AbortSignal): Promise<BrowserToolResult> {
  const result = await searchWeb(input, signal ?? new AbortController().signal)
  return {
    output: result.output,
    title: result.query,
    metadata: { provider: "exa", numResults: result.numResults, ...(result.truncated ? { truncated: true } : {}) },
  }
}

async function executeJavaScriptTool(
  agent: BrowserAgentName,
  input: Record<string, unknown>,
  context?: BrowserToolContext,
): Promise<BrowserToolResult> {
  if (!context) throw new Error("JavaScript execution is not available outside the browser runtime")
  await context.updateMetadata({ toolCalls: [] })
  const result = await context.executeJavaScript({
    code: requiredString(input, "code"),
    tools: context.tools.filter((tool) => !["execute", "python", "websearch"].includes(tool.name)),
    signal: context.signal,
    runTool: async (name, toolInput, signal) => (await context.runTool(name, toolInput, signal)).output,
    onToolCalls: (toolCalls: JavaScriptToolCall[]) => context.updateMetadata({ toolCalls }),
  })
  if (!result.ok)
    throw new BrowserToolError(result.error, {
      toolCalls: result.toolCalls,
      error: true,
      ...(result.truncated ? { truncated: true } : {}),
    })
  return {
    output: result.output,
    title: "execute",
    metadata: { toolCalls: result.toolCalls, ...(result.truncated ? { truncated: true } : {}) },
  }
}

async function executePythonTool(
  store: WorkspaceStore,
  input: Record<string, unknown>,
  context?: BrowserToolContext,
): Promise<BrowserToolResult> {
  if (!context?.executePython) throw new Error("Python execution is not available outside the browser runtime")
  requireInputKeys(input, ["code"])
  const files = store.workspaceFilesBytes()
  const bytes = files.reduce((total, file) => total + file.data.byteLength, 0)
  const metadata = {
    runtime: "micropython",
    version: "1.28.0",
    files: files.length,
    bytes,
  }
  const result = await context.executePython({ code: requiredString(input, "code", true), files, signal: context.signal })
  if (!result.ok)
    throw new BrowserToolError(
      [result.stdout ? `stdout:\n${result.stdout}` : "", result.error].filter(Boolean).join("\n"),
      { ...metadata, error: true, ...(result.truncated ? { truncated: true } : {}) },
    )
  const output = result.stderr
    ? `${result.stdout}${result.stdout && !result.stdout.endsWith("\n") ? "\n" : ""}stderr:\n${result.stderr}`
    : result.stdout || "Python completed without output"
  return {
    output,
    title: "python",
    metadata: { ...metadata, ...(result.truncated ? { truncated: true } : {}) },
  }
}

function read(store: WorkspaceStore, input: Record<string, unknown>): BrowserToolResult {
  const path = requiredString(input, "filePath")
  const file = requiredFile(store, path)
  const offset = optionalInteger(input, "offset", 1)
  const limit = Math.min(optionalInteger(input, "limit", 2000), 2000)
  const lines = file.content.split("\n")
  const selected = lines.slice(offset - 1, offset - 1 + limit)
  const output = boundOutput(selected.map((line, index) => `${offset + index}: ${line}`).join("\n"))
  return { output, title: file.path, metadata: { loaded: [], lines: selected.length } }
}

async function write(
  store: WorkspaceStore,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  captureFile?: (filePath: string) => void,
): Promise<BrowserToolResult> {
  const path = requiredString(input, "filePath")
  const content = requiredString(input, "content", true)
  return store.commitWorkspaceMutation(() => {
    const bytes = assertWorkspaceCapacity(store, path, content)
    captureFile?.(path)
    const file = store.writeWorkspaceFile(path, content)
    return {
      output: `Wrote ${bytes} bytes to ${file.path}`,
      title: file.path,
      metadata: { diagnostics: {} },
    }
  }, signal)
}

async function edit(
  store: WorkspaceStore,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  captureFile?: (filePath: string) => void,
): Promise<BrowserToolResult> {
  const path = requiredString(input, "filePath")
  const oldString = requiredString(input, "oldString", true)
  const newString = requiredString(input, "newString", true)
  if (!oldString) throw new Error("oldString cannot be empty")
  return store.commitWorkspaceMutation(() => {
    const file = requiredFile(store, path)
    const count = file.content.split(oldString).length - 1
    if (count === 0) throw new Error(`oldString was not found in ${file.path}`)
    if (count > 1 && input.replaceAll !== true)
      throw new Error(`oldString occurs ${count} times; set replaceAll to true`)
    const content =
      input.replaceAll === true
        ? file.content.replaceAll(oldString, newString)
        : file.content.replace(oldString, newString)
    assertWorkspaceCapacity(store, path, content)
    captureFile?.(path)
    store.writeWorkspaceFile(path, content)
    const diff = simpleDiff(file.path, file.content, content)
    return {
      output: `Replaced ${input.replaceAll === true ? count : 1} occurrence${count === 1 ? "" : "s"} in ${file.path}`,
      title: file.path,
      metadata: { ...(diff ? { diff } : {}), diagnostics: {} },
    }
  }, signal)
}

function glob(store: WorkspaceStore, input: Record<string, unknown>): BrowserToolResult {
  const pattern = requiredString(input, "pattern")
  const directory = optionalPath(input.path)
  const matches = matchingWorkspaceFiles(store, directory, pattern)
  return {
    output: boundOutput(matches.map((file) => file.path).join("\n") || "No files matched"),
    title: pattern,
    metadata: { count: matches.length },
  }
}

async function grep(
  store: WorkspaceStore,
  input: Record<string, unknown>,
  signal: AbortSignal | undefined,
  runWasi: WasiExecutor | undefined,
): Promise<BrowserToolResult> {
  const pattern = requiredString(input, "pattern", true)
  if (!pattern) throw new Error("pattern cannot be empty")
  if (!runWasi) throw new Error("ripgrep WASI execution is not available outside the browser runtime")
  const directory = optionalPath(input.path)
  const include = typeof input.include === "string" && input.include ? input.include : undefined
  const searchable = workspaceFiles(store, directory).filter((file) => !file.binary)
  const files = searchable.map((file, index) => ({
    path: `${String(index).padStart(8, "0")}/${file.path}`,
    data: store.readWorkspaceFileBytes(file.path)!,
  }))
  const result = await runWasi({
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
      ...(include ? ["--glob", include.startsWith("**/") ? include : `**/${include.replace(/^\/+/, "")}`] : []),
      "--",
      pattern,
      ".",
    ],
    env: { NO_COLOR: "1", TERM: "dumb" },
    files,
    signal: signal ?? new AbortController().signal,
  })
  if (result.exitCode > 1) throw new Error(result.stderr.trim() || `ripgrep exited with status ${result.exitCode}`)
  const lines = result.stdout.split("\n").filter(Boolean)
  const matches = lines.slice(0, 2000).map((line) => {
    const [filePath, lineNumber, ...content] = line.split("\x1F")
    if (!filePath || !lineNumber || !content.length) throw new Error("ripgrep returned malformed match output")
    const guestPath = filePath.replace(/^\.\//, "")
    const separator = guestPath.indexOf("/")
    if (separator === -1) throw new Error("ripgrep returned malformed match output")
    const index = Number(guestPath.slice(0, separator))
    const source = searchable[index]
    if (!Number.isSafeInteger(index) || !source) throw new Error("ripgrep returned an unknown workspace file")
    return `${source.path}:${lineNumber}: ${content.join("\x1F")}`
  })
  const output = matches.join("\n") || "No matches found"
  const bounded = boundOutput(output)
  const truncated = lines.length > matches.length || bounded !== output
  return {
    output: bounded,
    title: pattern,
    metadata: { engine: "ripgrep-wasi", matches: matches.length, ...(truncated ? { truncated: true } : {}) },
  }
}

function list(store: WorkspaceStore, input: Record<string, unknown>): BrowserToolResult {
  const directory = optionalPath(input.path)
  const files = workspaceFiles(store, directory)
  return {
    output: boundOutput(files.map((file) => file.path).join("\n") || "Workspace is empty"),
    title: directory || "/workspace",
    metadata: { count: files.length },
  }
}

async function remove(
  store: WorkspaceStore,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  captureFile?: (filePath: string) => void,
): Promise<BrowserToolResult> {
  const path = requiredString(input, "filePath")
  return store.commitWorkspaceMutation(() => {
    const normalized = normalizeWorkspacePath(path)
    if (!store.workspaceFileInfo(normalized)) throw new Error(`File not found: ${normalized}`)
    captureFile?.(normalized)
    if (!store.deleteWorkspaceFile(normalized)) throw new Error(`File not found: ${normalized}`)
    return { output: `Deleted ${normalized}`, title: normalized, metadata: {} }
  }, signal)
}

function workspaceFiles(store: WorkspaceStore, directory: string) {
  const prefix = directory ? `${directory}/` : ""
  return store.workspaceFileInfos().filter((file) => file.path.startsWith(prefix))
}

function relativeTo(filePath: string, directory: string) {
  return directory ? filePath.slice(directory.length + 1) : filePath
}

function matchingWorkspaceFiles(store: WorkspaceStore, directory: string, pattern: string) {
  const match = compileGlob(pattern)
  let work = 0
  return workspaceFiles(store, directory).filter((file) => {
    const path = relativeTo(file.path, directory)
    work += pattern.length * Math.max(1, path.length)
    if (work > 20_000_000) throw new Error("Glob search is too broad; use a narrower path or pattern")
    return match(path)
  })
}

function optionalPath(value: unknown) {
  if (value === undefined || value === null || value === "") return ""
  if (typeof value !== "string") throw new Error("path must be a string")
  return normalizeWorkspacePath(value)
}

function requiredFile(store: WorkspaceStore, filePath: string) {
  const file = store.workspaceFile(filePath)
  if (!file) throw new Error(`File not found: ${normalizeWorkspacePath(filePath)}`)
  return file
}

function requiredString(input: Record<string, unknown>, key: string, allowEmpty = false) {
  const value = input[key]
  if (typeof value !== "string" || (!allowEmpty && !value)) throw new Error(`${key} must be a non-empty string`)
  return value
}

function requireInputKeys(input: Record<string, unknown>, expected: string[]) {
  const keys = Object.keys(input).toSorted()
  const allowed = expected.toSorted()
  if (keys.length !== allowed.length || keys.some((key, index) => key !== allowed[index]))
    throw new Error("Python tool input has unexpected fields")
}

function optionalInteger(input: Record<string, unknown>, key: string, fallback: number) {
  const value = input[key]
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || Number(value) < 1) throw new Error(`${key} must be a positive integer`)
  return Number(value)
}

export function globMatches(pattern: string, value: string) {
  return compileGlob(pattern)(value)
}

function compileGlob(pattern: string) {
  if (pattern.length > 500) throw new Error("Glob patterns are limited to 500 characters")
  const tokens: (string | { type: "star" | "globstar" | "globstar-slash" | "question" })[] = []
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index]!
    if (character === "*" && pattern[index + 1] === "*") {
      if (pattern[index + 2] === "/") {
        tokens.push({ type: "globstar-slash" })
        index += 2
        continue
      }
      tokens.push({ type: "globstar" })
      index += 1
      continue
    }
    if (character === "*") {
      tokens.push({ type: "star" })
      continue
    }
    if (character === "?") {
      tokens.push({ type: "question" })
      continue
    }
    tokens.push(character)
  }

  return (value: string) => {
    let previous = new Uint8Array(value.length + 1)
    previous[0] = 1
    tokens.forEach((token) => {
      const current = new Uint8Array(value.length + 1)
      if (typeof token === "string") {
        for (let index = 1; index <= value.length; index++)
          current[index] = Number(Boolean(previous[index - 1] && value[index - 1] === token))
      } else if (token.type === "question") {
        for (let index = 1; index <= value.length; index++)
          current[index] = Number(Boolean(previous[index - 1] && value[index - 1] !== "/"))
      } else if (token.type === "star" || token.type === "globstar") {
        current[0] = previous[0]!
        for (let index = 1; index <= value.length; index++)
          current[index] = Number(
            Boolean(previous[index] || (current[index - 1] && (token.type === "globstar" || value[index - 1] !== "/"))),
          )
      } else {
        current[0] = previous[0]!
        let reachable = Boolean(previous[0])
        for (let index = 1; index <= value.length; index++) {
          current[index] = Number(Boolean(previous[index] || (reachable && value[index - 1] === "/")))
          reachable ||= Boolean(previous[index])
        }
      }
      previous = current
    })
    return Boolean(previous[value.length])
  }
}

function assertWorkspaceCapacity(store: WorkspaceStore, filePath: string, content: string) {
  const path = normalizeWorkspacePath(filePath)
  const bytes = encodeWorkspaceText(content, path).byteLength
  if (bytes > 2 * 1024 * 1024) throw new Error("Browser workspace files are limited to 2 MiB")
  const total = store
    .workspaceFileInfos()
    .filter((file) => file.path !== path)
    .reduce((size, file) => size + file.size, bytes)
  if (total > 50 * 1024 * 1024) throw new Error("The browser workspace is limited to 50 MiB")
  if (!store.workspaceFileInfo(path) && store.workspaceFileInfos().length >= 10_000)
    throw new Error("The browser workspace is limited to 10,000 files")
  return bytes
}

function boundOutput(value: string) {
  if (value.length <= 128 * 1024) return value
  const edge = 64 * 1024
  return `${value.slice(0, edge)}\n\n... output truncated ...\n\n${value.slice(-edge)}`
}

function simpleDiff(filePath: string, before: string, after: string) {
  if (before.length + after.length > 128 * 1024) return
  const beforeLines = before.split("\n")
  const afterLines = after.split("\n")
  return [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -1,${beforeLines.length} +1,${afterLines.length} @@`,
    ...beforeLines.map((line) => `-${line}`),
    ...afterLines.map((line) => `+${line}`),
  ].join("\n")
}
