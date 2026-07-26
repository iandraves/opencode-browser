import { parsePatch, type StructuredPatch } from "diff"

export type DiffRowType = "add" | "remove" | "context" | "empty"

export type DiffSide = {
  content: string
  lineNumber?: number
  type: DiffRowType
}

export type UnifiedDiffRow = DiffSide & { hunkStart?: boolean }
export type SplitDiffRow = { left: DiffSide; right: DiffSide; hunkStart?: boolean }

export type DiffModel = {
  patch?: StructuredPatch
  error?: Error
  unified: UnifiedDiffRow[]
  split: SplitDiffRow[]
}

const empty = (): DiffSide => ({ content: "", type: "empty" })

export function parseDiffModel(source: string): DiffModel {
  if (!source) return { unified: [], split: [] }
  try {
    const patch = parsePatch(source)[0]
    if (!patch) return { unified: [], split: [] }
    return { patch, unified: unifiedRows(patch), split: splitRows(patch) }
  } catch (error) {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
      unified: [],
      split: [],
    }
  }
}

function unifiedRows(patch: StructuredPatch) {
  return patch.hunks.flatMap((hunk) => {
    let oldLine = hunk.oldStart
    let newLine = hunk.newStart
    let first = true
    return hunk.lines.flatMap((line): UnifiedDiffRow[] => {
      const marker = line[0]
      if (marker === "\\") return []
      const hunkStart = first
      first = false
      if (marker === "+") return [{ content: line.slice(1), lineNumber: newLine++, type: "add", hunkStart }]
      if (marker === "-") return [{ content: line.slice(1), lineNumber: oldLine++, type: "remove", hunkStart }]
      if (marker === " ") {
        const row = { content: line.slice(1), lineNumber: newLine, type: "context" as const, hunkStart }
        oldLine += 1
        newLine += 1
        return [row]
      }
      return []
    })
  })
}

function splitRows(patch: StructuredPatch) {
  return patch.hunks.flatMap((hunk) => {
    const rows: SplitDiffRow[] = []
    let oldLine = hunk.oldStart
    let newLine = hunk.newStart
    let index = 0
    while (index < hunk.lines.length) {
      const line = hunk.lines[index]!
      const marker = line[0]
      if (marker === " ") {
        rows.push({
          left: { content: line.slice(1), lineNumber: oldLine++, type: "context" },
          right: { content: line.slice(1), lineNumber: newLine++, type: "context" },
        })
        index += 1
        continue
      }
      if (marker === "\\") {
        index += 1
        continue
      }
      const removed: DiffSide[] = []
      const added: DiffSide[] = []
      while (index < hunk.lines.length) {
        const changed = hunk.lines[index]!
        if (changed[0] === " " || changed[0] === "\\") break
        if (changed[0] === "-") removed.push({ content: changed.slice(1), lineNumber: oldLine++, type: "remove" })
        if (changed[0] === "+") added.push({ content: changed.slice(1), lineNumber: newLine++, type: "add" })
        index += 1
      }
      Array.from({ length: Math.max(removed.length, added.length) }, (_, position) =>
        rows.push({ left: removed[position] ?? empty(), right: added[position] ?? empty() }),
      )
    }
    if (rows[0]) rows[0].hunkStart = true
    return rows
  })
}
