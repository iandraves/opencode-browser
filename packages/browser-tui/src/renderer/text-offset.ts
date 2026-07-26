import stringWidth from "string-width"

type Segment = { segment: string; index: number }

export function graphemeSegments(value: string): Segment[] {
  if (typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })
    return [...segmenter.segment(value)].map((item) => ({ segment: item.segment, index: item.index }))
  }
  let index = 0
  return Array.from(value, (segment) => {
    const result = { segment, index }
    index += segment.length
    return result
  })
}

export function displayWidth(value: string) {
  return graphemeSegments(value).reduce(
    (width, part) => width + (part.segment === "\n" ? 1 : Math.max(0, stringWidth(part.segment))),
    0,
  )
}

export function displayOffsetToIndex(value: string, offset: number) {
  if (offset <= 0) return 0
  let width = 0
  for (const part of graphemeSegments(value)) {
    const next = width + displayWidth(part.segment)
    if (next > offset) return part.index
    width = next
  }
  return value.length
}

export function indexToDisplayOffset(value: string, index: number) {
  if (index <= 0) return 0
  const segments = graphemeSegments(value)
  let width = 0
  for (let position = 0; position < segments.length; position++) {
    const part = segments[position]!
    const end = segments[position + 1]?.index ?? value.length
    if (index < end) return width
    width += displayWidth(part.segment)
  }
  return width
}

export function textMutation(previous: string, next: string) {
  const before = graphemeSegments(previous)
  const after = graphemeSegments(next)
  let prefix = 0
  while (prefix < before.length && prefix < after.length && before[prefix]!.segment === after[prefix]!.segment) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - suffix - 1]!.segment === after[after.length - suffix - 1]!.segment
  ) {
    suffix += 1
  }
  const startIndex = before[prefix]?.index ?? previous.length
  const previousEnd = before[before.length - suffix]?.index ?? previous.length
  const nextEnd = after[after.length - suffix]?.index ?? next.length
  return {
    start: displayWidth(previous.slice(0, startIndex)),
    removed: displayWidth(previous.slice(startIndex, previousEnd)),
    inserted: displayWidth(next.slice(startIndex, nextEnd)),
  }
}

export function lineColumnToDisplayOffset(value: string, row: number, column: number) {
  const lines = value.split("\n")
  const target = Math.max(0, Math.min(lines.length - 1, row))
  const before = lines.slice(0, target).reduce((width, line) => width + displayWidth(line) + 1, 0)
  return before + Math.max(0, Math.min(displayWidth(lines[target] ?? ""), column))
}

export function previousDisplayOffset(value: string, offset: number) {
  const boundaries = graphemeSegments(value).map((part) => indexToDisplayOffset(value, part.index))
  return boundaries.filter((boundary) => boundary < offset).at(-1) ?? 0
}

export function nextDisplayOffset(value: string, offset: number) {
  const end = displayWidth(value)
  return (
    graphemeSegments(value)
      .map((part, index, parts) => indexToDisplayOffset(value, parts[index + 1]?.index ?? value.length))
      .find((boundary) => boundary > offset) ?? end
  )
}
