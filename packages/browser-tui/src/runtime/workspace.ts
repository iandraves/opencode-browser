export const workspaceDirectory = "/workspace"

export type WorkspaceFile = {
  path: string
  content: string
  updated: number
}

export type WorkspaceEntry = {
  path: string
  type: "file" | "directory"
}

export function normalizeWorkspacePath(value: string) {
  if (value.includes("\0")) throw new Error("Workspace paths cannot contain null bytes")
  if (value.length > 1024) throw new Error("Workspace paths are limited to 1,024 characters")
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error("Workspace paths cannot contain control characters")
  const portable = value.replaceAll("\\", "/")
  const relative =
    portable === workspaceDirectory ? "" : portable.startsWith(`${workspaceDirectory}/`) ? portable.slice(11) : portable
  if (relative.startsWith("/")) throw new Error(`Path is outside ${workspaceDirectory}: ${value}`)
  const parts = relative.split("/").filter((part) => part && part !== ".")
  if (parts.includes("..")) throw new Error(`Path is outside ${workspaceDirectory}: ${value}`)
  return parts.join("/")
}

export function workspaceMime(filePath: string) {
  const extension = filePath.split(".").at(-1)?.toLowerCase()
  if (extension === "json") return "application/json"
  if (extension === "html") return "text/html"
  if (extension === "css") return "text/css"
  if (extension === "js" || extension === "mjs" || extension === "cjs") return "text/javascript"
  if (extension === "ts" || extension === "tsx") return "text/typescript"
  if (extension === "jsx") return "text/jsx"
  if (extension === "md" || extension === "mdx") return "text/markdown"
  if (extension === "svg") return "image/svg+xml"
  if (extension === "xml") return "application/xml"
  if (extension === "yaml" || extension === "yml") return "application/yaml"
  return "text/plain"
}

export function workspaceEntries(files: readonly WorkspaceFile[]) {
  const directories = new Set<string>()
  files.forEach((file) => {
    const parts = file.path.split("/")
    parts.slice(0, -1).forEach((_, index) => directories.add(`${parts.slice(0, index + 1).join("/")}/`))
  })
  return [
    ...files.map((file): WorkspaceEntry => ({ path: file.path, type: "file" })),
    ...[...directories].map((path): WorkspaceEntry => ({ path, type: "directory" })),
  ].toSorted((left, right) => left.path.localeCompare(right.path))
}

export function findWorkspaceEntries(
  files: readonly WorkspaceFile[],
  query: string,
  type?: WorkspaceEntry["type"],
  limit = 20,
) {
  const value = query.toLowerCase().replace(/^@/, "")
  return workspaceEntries(files)
    .filter((entry) => !type || entry.type === type)
    .filter((entry) => entry.path.toLowerCase().includes(value))
    .toSorted((left, right) => {
      const leftIndex = left.path.toLowerCase().indexOf(value)
      const rightIndex = right.path.toLowerCase().indexOf(value)
      return leftIndex - rightIndex || left.path.localeCompare(right.path)
    })
    .slice(0, Math.max(1, limit))
}

export function listWorkspaceEntries(files: readonly WorkspaceFile[], directory = "") {
  const path = normalizeWorkspacePath(directory)
  const prefix = path ? `${path}/` : ""
  return workspaceEntries(files).filter((entry) => {
    if (!entry.path.startsWith(prefix) || entry.path === prefix) return false
    return !entry.path.slice(prefix.length).replace(/\/$/, "").includes("/")
  })
}
