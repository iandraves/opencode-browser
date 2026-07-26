export type WorkspaceBundle = {
  version: 2
  files: { path: string; content: string }[]
}

const maxFileBytes = 2 * 1024 * 1024
const maxWorkspaceBytes = 50 * 1024 * 1024
const maxWorkspaceFiles = 10_000
const maxBundleBytes = 128 * 1024 * 1024
const maxEncodedFileLength = Math.ceil((maxFileBytes * 4) / 3) + 4

export async function readTextFiles(files: File[]) {
  if (files.length > maxWorkspaceFiles) throw new Error("The browser workspace is limited to 10,000 files")
  const paths = files.map((file) => file.webkitRelativePath || file.name)
  const root = paths[0]?.split("/")[0]
  const stripRoot = Boolean(root && paths.every((path) => path.startsWith(`${root}/`)))
  const imported: { path: string; content: string }[] = []
  let skipped = 0
  let total = 0
  for (let index = 0; index < files.length; index++) {
    const file = files[index]!
    if (file.size > maxFileBytes) {
      skipped += 1
      continue
    }
    if (total + file.size > maxWorkspaceBytes) throw new Error("The browser workspace is limited to 50 MiB")
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (bytes.includes(0)) {
      skipped += 1
      continue
    }
    try {
      imported.push({
        path: stripRoot ? paths[index]!.slice(root!.length + 1) : paths[index]!,
        content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
      })
      total += file.size
    } catch {
      skipped += 1
    }
  }
  return { files: imported, skipped }
}

export async function readWorkspaceBundle(file: Blob): Promise<WorkspaceBundle> {
  assertWorkspaceBundleSize(file)
  const bundle = record(JSON.parse(await file.text()))
  if (bundle?.version !== 2 || !Array.isArray(bundle.files)) throw new Error("Unsupported browser workspace bundle")
  if (bundle.files.length > maxWorkspaceFiles) throw new Error("The browser workspace is limited to 10,000 files")

  let total = 0
  const files = bundle.files.map((value) => {
    const entry = record(value)
    if (typeof entry?.path !== "string" || typeof entry.data !== "string")
      throw new Error("Browser workspace bundle contains an invalid file")
    if (entry.data.length > maxEncodedFileLength) throw new Error("Browser workspace files are limited to 2 MiB")
    const bytes = decodeBase64(entry.data)
    if (bytes.byteLength > maxFileBytes) throw new Error("Browser workspace files are limited to 2 MiB")
    total += bytes.byteLength
    if (total > maxWorkspaceBytes) throw new Error("The browser workspace is limited to 50 MiB")
    return {
      path: entry.path,
      content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    }
  })
  return { version: 2, files }
}

export function assertWorkspaceBundleSize(file: Blob) {
  if (file.size > maxBundleBytes) throw new Error("Browser workspace bundles are limited to 128 MiB")
}

export function createWorkspaceBundle(files: { path: string; content: string }[]) {
  if (files.length > maxWorkspaceFiles) throw new Error("The browser workspace is limited to 10,000 files")
  const prefix = '{"version":2,"files":['
  const parts: BlobPart[] = [prefix]
  let workspaceBytes = 0
  let bundleBytes = prefix.length
  files.forEach((file, index) => {
    const bytes = new TextEncoder().encode(file.content)
    if (bytes.byteLength > maxFileBytes) throw new Error("Browser workspace files are limited to 2 MiB")
    workspaceBytes += bytes.byteLength
    if (workspaceBytes > maxWorkspaceBytes) throw new Error("The browser workspace is limited to 50 MiB")
    const entry = `${index ? "," : ""}${JSON.stringify({ path: file.path, data: encodeBase64(bytes) })}`
    bundleBytes += new TextEncoder().encode(entry).byteLength
    if (bundleBytes + 2 > maxBundleBytes) throw new Error("Browser workspace bundles are limited to 128 MiB")
    parts.push(entry)
  })
  parts.push("]}")
  return new Blob(parts, { type: "application/json" })
}

function encodeBase64(bytes: Uint8Array) {
  let binary = ""
  for (let index = 0; index < bytes.length; index += 32_768)
    binary += String.fromCharCode(...bytes.subarray(index, index + 32_768))
  return btoa(binary)
}

function decodeBase64(value: string) {
  const binary = atob(value)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return
  return value as Record<string, unknown>
}
