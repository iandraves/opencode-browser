import type { Agent } from "@opencode-ai/sdk/v2/client"
import type { ProviderTool } from "./provider"
import { normalizeWorkspacePath, type WorkspaceFile } from "./workspace"

type WorkspaceStore = {
  workspaceFiles(): WorkspaceFile[]
  workspaceFile(filePath: string): WorkspaceFile | undefined
  writeWorkspaceFile(filePath: string, content: string): WorkspaceFile
  deleteWorkspaceFile(filePath: string): boolean
  save(): Promise<void>
}

export type BrowserToolResult = {
  output: string
  title: string
  metadata: Record<string, unknown>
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
    permission: [{ permission: "*", pattern: "*", action: "allow" }],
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
    description: "Create or replace a UTF-8 text file in the browser workspace.",
    inputSchema: {
      type: "object",
      properties: { filePath, content: { type: "string" } },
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
    description: "Find a literal text string in browser workspace files.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Literal text to find" },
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
]

export function browserToolsForAgent(agent: BrowserAgentName) {
  if (agent === "build") return browserTools
  return browserTools.filter((tool) => ["read", "list", "glob", "grep"].includes(tool.name))
}

export async function executeBrowserTool(
  store: WorkspaceStore,
  agent: BrowserAgentName,
  name: string,
  input: Record<string, unknown>,
) {
  if (!browserTools.some((tool) => tool.name === name)) throw new Error(`Browser tool is not available: ${name}`)
  if (!browserToolsForAgent(agent).some((tool) => tool.name === name))
    throw new Error(`Browser tool is not permitted for the ${agent} agent: ${name}`)
  if (name === "read") return read(store, input)
  if (name === "write") return write(store, input)
  if (name === "edit") return edit(store, input)
  if (name === "glob") return glob(store, input)
  if (name === "grep") return grep(store, input)
  if (name === "list") return list(store, input)
  if (name === "delete") return remove(store, input)
  throw new Error(`Browser tool is not available: ${name}`)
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

async function write(store: WorkspaceStore, input: Record<string, unknown>): Promise<BrowserToolResult> {
  const path = requiredString(input, "filePath")
  const content = requiredString(input, "content", true)
  assertWorkspaceCapacity(store, path, content)
  const file = store.writeWorkspaceFile(path, content)
  await store.save()
  return {
    output: `Wrote ${new TextEncoder().encode(content).byteLength} bytes to ${file.path}`,
    title: file.path,
    metadata: { diagnostics: [] },
  }
}

async function edit(store: WorkspaceStore, input: Record<string, unknown>): Promise<BrowserToolResult> {
  const path = requiredString(input, "filePath")
  const file = requiredFile(store, path)
  const oldString = requiredString(input, "oldString", true)
  const newString = requiredString(input, "newString", true)
  if (!oldString) throw new Error("oldString cannot be empty")
  const count = file.content.split(oldString).length - 1
  if (count === 0) throw new Error(`oldString was not found in ${file.path}`)
  if (count > 1 && input.replaceAll !== true) throw new Error(`oldString occurs ${count} times; set replaceAll to true`)
  const content =
    input.replaceAll === true
      ? file.content.replaceAll(oldString, newString)
      : file.content.replace(oldString, newString)
  assertWorkspaceCapacity(store, path, content)
  store.writeWorkspaceFile(path, content)
  await store.save()
  const diff = simpleDiff(file.path, file.content, content)
  return {
    output: `Replaced ${input.replaceAll === true ? count : 1} occurrence${count === 1 ? "" : "s"} in ${file.path}`,
    title: file.path,
    metadata: { ...(diff ? { diff } : {}), diagnostics: [] },
  }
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

function grep(store: WorkspaceStore, input: Record<string, unknown>): BrowserToolResult {
  const pattern = requiredString(input, "pattern", true)
  if (!pattern) throw new Error("pattern cannot be empty")
  const directory = optionalPath(input.path)
  const include = typeof input.include === "string" && input.include ? input.include : undefined
  const matches = (include ? matchingWorkspaceFiles(store, directory, include) : workspaceFiles(store, directory))
    .flatMap((file) =>
      file.content
        .split("\n")
        .flatMap((line, index) => (line.includes(pattern) ? [`${file.path}:${index + 1}: ${line}`] : [])),
    )
    .slice(0, 2000)
  return {
    output: boundOutput(matches.join("\n") || "No matches found"),
    title: pattern,
    metadata: { matches: matches.length },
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

async function remove(store: WorkspaceStore, input: Record<string, unknown>): Promise<BrowserToolResult> {
  const path = requiredString(input, "filePath")
  if (!store.deleteWorkspaceFile(path)) throw new Error(`File not found: ${normalizeWorkspacePath(path)}`)
  await store.save()
  return { output: `Deleted ${normalizeWorkspacePath(path)}`, title: normalizeWorkspacePath(path), metadata: {} }
}

function workspaceFiles(store: WorkspaceStore, directory: string) {
  const prefix = directory ? `${directory}/` : ""
  return store.workspaceFiles().filter((file) => file.path.startsWith(prefix))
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
  const encoder = new TextEncoder()
  const bytes = encoder.encode(content).byteLength
  if (bytes > 2 * 1024 * 1024) throw new Error("Browser workspace files are limited to 2 MiB")
  const path = normalizeWorkspacePath(filePath)
  const total = store
    .workspaceFiles()
    .filter((file) => file.path !== path)
    .reduce((size, file) => size + encoder.encode(file.content).byteLength, bytes)
  if (total > 50 * 1024 * 1024) throw new Error("The browser workspace is limited to 50 MiB")
  if (!store.workspaceFile(path) && store.workspaceFiles().length >= 10_000)
    throw new Error("The browser workspace is limited to 10,000 files")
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
