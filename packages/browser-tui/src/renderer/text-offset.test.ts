import { describe, expect, test } from "bun:test"
import { BrowserExtmarks } from "./extmarks"
import {
  displayOffsetToIndex,
  displayWidth,
  indexToDisplayOffset,
  lineColumnToDisplayOffset,
  nextDisplayOffset,
  previousDisplayOffset,
  textMutation,
} from "./text-offset"

describe("browser textarea display offsets", () => {
  test("converts grapheme, wide-character, and newline offsets", () => {
    const value = "A界e\u0301👨‍👩‍👧‍👦\nB"
    expect(displayWidth(value)).toBe(8)
    expect(indexToDisplayOffset(value, 1)).toBe(1)
    expect(indexToDisplayOffset(value, 2)).toBe(3)
    expect(indexToDisplayOffset(value, 3)).toBe(3)
    expect(displayOffsetToIndex(value, 2)).toBe(1)
    expect(displayOffsetToIndex(value, 3)).toBe(2)
    expect(displayOffsetToIndex(value, 4)).toBe(4)
    expect(displayOffsetToIndex(value, 6)).toBe(15)
    expect(displayOffsetToIndex(value, 7)).toBe(16)
    expect(lineColumnToDisplayOffset(value, 1, 1)).toBe(8)
  })

  test("moves only across grapheme boundaries", () => {
    const value = "a界👨‍👩‍👧‍👦b"
    expect(nextDisplayOffset(value, 1)).toBe(3)
    expect(nextDisplayOffset(value, 3)).toBe(5)
    expect(previousDisplayOffset(value, 5)).toBe(3)
    expect(previousDisplayOffset(value, 3)).toBe(1)
  })

  test("derives the minimal native edit in display cells", () => {
    expect(textMutation("before @file after", "!before @file after")).toEqual({ start: 0, removed: 0, inserted: 1 })
    expect(textMutation("A界B", "A好B")).toEqual({ start: 1, removed: 2, inserted: 2 })
    expect(textMutation("e", "e\u0301")).toEqual({ start: 0, removed: 1, inserted: 1 })
  })
})

describe("browser extmarks", () => {
  test("shifts unaffected marks and preserves containing marks", () => {
    const extmarks = new BrowserExtmarks()
    const typeId = extmarks.registerType("prompt-part")
    const id = extmarks.create({ start: 7, end: 12, typeId, virtual: true })

    extmarks.replace(0, 0, 2)
    expect(extmarks.get(id)).toMatchObject({ start: 9, end: 14 })
    extmarks.replace(11, 0, 1)
    expect(extmarks.get(id)).toMatchObject({ start: 9, end: 15 })
    extmarks.replace(2, 3, 1)
    expect(extmarks.get(id)).toMatchObject({ start: 7, end: 13 })
  })

  test("shrinks overlaps, deletes covered marks, and restores snapshots", () => {
    const extmarks = new BrowserExtmarks()
    const outer = extmarks.create({ start: 2, end: 12, virtual: true })
    const covered = extmarks.create({ start: 5, end: 8, virtual: true })
    const later = extmarks.create({ start: 14, end: 16, virtual: true })
    const snapshot = extmarks.snapshot()

    extmarks.replace(4, 6, 0)
    expect(extmarks.get(outer)).toMatchObject({ start: 2, end: 6 })
    expect(extmarks.get(covered)).toBeNull()
    expect(extmarks.get(later)).toMatchObject({ start: 8, end: 10 })

    extmarks.restore(snapshot)
    expect(extmarks.getAll()).toEqual(snapshot.values)
    expect(extmarks.registerType("prompt-part")).toBe(extmarks.registerType("prompt-part"))
  })
})
