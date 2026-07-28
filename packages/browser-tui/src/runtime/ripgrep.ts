import { wasiLimits, wasiUtf8Bytes, type WasiExecutionOptions, type WasiExecutionResult } from "./wasi-protocol"
import { isWorkspacePathUnicode } from "./workspace"

export type RipgrepExecutor = (options: WasiExecutionOptions) => Promise<WasiExecutionResult>

export type RipgrepSnapshotOptions = {
  pattern: string
  files: readonly { path: string; data: Uint8Array }[]
  signal: AbortSignal
  execute: RipgrepExecutor
  include?: string
  flags?: readonly string[]
  maxCount?: number
}

export async function searchRipgrepSnapshot(options: RipgrepSnapshotOptions) {
  const sources = selectSources(options.files)
  const omitted = options.files.length - sources.length
  const result = await options.execute({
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
      ...(options.include
        ? ["--glob", options.include.startsWith("**/") ? options.include : `**/${options.include.replace(/^\/+/, "")}`]
        : []),
      ...(options.flags ?? []),
      ...(options.maxCount ? ["--max-count", String(options.maxCount)] : []),
      "--",
      options.pattern,
      ".",
    ],
    files: sources.map((file, index) => ({
      path: `${String(index).padStart(8, "0")}/${file.path}`,
      data: file.data,
    })),
    signal: options.signal,
  })
  const output = result.stdout.split("\n")
  const partial = result.truncated && !result.stdout.endsWith("\n") ? output.pop() : undefined
  const matches = [...output.filter(Boolean).map((line) => ({ line, partial: false })), ...(partial ? [{ line: partial, partial: true }] : [])]
  const lines: string[] = []
  let bytes = 0
  let truncated = result.truncated || omitted > 0
  for (const match of matches) {
    const line = mapRipgrepLine(match.line, sources, match.partial)
    const size = wasiUtf8Bytes(line) + 1
    if (bytes + size <= wasiLimits.stdoutBytes) {
      lines.push(line)
      bytes += size
      continue
    }
    const marker = mapRipgrepLine(match.line, sources, true)
    if (bytes + wasiUtf8Bytes(marker) + 1 <= wasiLimits.stdoutBytes) lines.push(marker)
    truncated = true
    break
  }
  return { ...result, truncated, lines, omitted }
}

function selectSources(files: RipgrepSnapshotOptions["files"]) {
  const selected: { path: string; data: Uint8Array }[] = []
  let fileBytes = 0
  let pathBytes = 0
  let pathComponents = 0
  let directoryPathBytes = 0
  files.toSorted((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0)).forEach((file) => {
    if (!isWorkspacePathUnicode(file.path)) return
    const guest = `${String(selected.length).padStart(8, "0")}/${file.path}`
    const encoded = new TextEncoder().encode(guest)
    let components = 1
    const directories = encoded.reduce((total, byte, index) => {
      if (byte !== 0x2f) return total
      components += 1
      return total + index + 11
    }, 0)
    if (
      selected.length >= wasiLimits.maxFiles ||
      file.data.byteLength > wasiLimits.fileBytes ||
      fileBytes + file.data.byteLength > wasiLimits.aggregateFileBytes ||
      encoded.byteLength > wasiLimits.filePathBytes ||
      pathBytes + encoded.byteLength > wasiLimits.aggregatePathBytes ||
      pathComponents + components > wasiLimits.aggregatePathComponents ||
      directoryPathBytes + directories > wasiLimits.aggregateDirectoryPathBytes
    )
      return
    selected.push({ path: file.path, data: file.data })
    fileBytes += file.data.byteLength
    pathBytes += encoded.byteLength
    pathComponents += components
    directoryPathBytes += directories
  })
  return selected
}

function mapRipgrepLine(line: string, sources: readonly { path: string }[], truncated: boolean) {
  const first = line.indexOf("\x1F")
  const second = line.indexOf("\x1F", first + 1)
  if (truncated && (first <= 0 || second === -1)) return "[ripgrep match output truncated]"
  if (first <= 0 || second === -1) throw new Error("ripgrep returned malformed match output")
  const filePath = line.slice(0, first)
  const lineNumber = line.slice(first + 1, second)
  if (!lineNumber) throw new Error("ripgrep returned malformed match output")
  const guestPath = filePath.replace(/^\.\//, "")
  const separator = guestPath.indexOf("/")
  if (separator === -1) throw new Error("ripgrep returned malformed match output")
  const index = Number(guestPath.slice(0, separator))
  const source = sources[index]
  if (!Number.isSafeInteger(index) || !source) throw new Error("ripgrep returned an unknown workspace file")
  return `${source.path}:${lineNumber}: ${truncated ? "[match text truncated]" : line.slice(second + 1)}`
}
