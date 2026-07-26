import { describe, expect, test } from "bun:test"
import { borderCells, type BorderCharacters, type BorderSide } from "./border-model"

const chars: BorderCharacters = {
  topLeft: "┌",
  topRight: "┐",
  bottomLeft: "└",
  bottomRight: "┘",
  horizontal: "─",
  vertical: "│",
}

const frame = (width: number, height: number, sides: BorderSide[], custom: Partial<BorderCharacters> = {}) => {
  const rows = Array.from({ length: height }, () => Array.from({ length: width }, () => " "))
  borderCells(width, height, sides, { ...chars, ...custom }).forEach((cell) => (rows[cell.y]![cell.x] = cell.char))
  return rows.map((row) => row.join(""))
}

describe("browser border cells", () => {
  test("paints a one-row bottom-only edge across the exact width", () => {
    expect(frame(5, 1, ["bottom"], { horizontal: "▀" })).toEqual(["▀▀▀▀▀"])
  })

  test("composes the prompt lower lip from adjacent boxes", () => {
    const left = frame(1, 1, ["left"], { vertical: "╹" })[0]
    const bottom = frame(4, 1, ["bottom"], { horizontal: "▀" })[0]
    expect(`${left}${bottom}`).toBe("╹▀▀▀▀")
  })

  test("keeps partial borders within their logical cells", () => {
    expect(frame(5, 3, ["top"])).toEqual(["─────", "     ", "     "])
    expect(frame(5, 3, ["left", "bottom"])).toEqual(["│    ", "│    ", "└────"])
    expect(frame(5, 3, ["right"])).toEqual(["    │", "    │", "    │"])
  })

  test("preserves empty custom corner cells", () => {
    const cells = borderCells(3, 1, ["left", "right", "bottom"], {
      ...chars,
      bottomLeft: "",
      bottomRight: "",
      horizontal: "▀",
    })
    expect(cells).toEqual([
      { x: 0, y: 0, char: "" },
      { x: 1, y: 0, char: "▀" },
      { x: 2, y: 0, char: "" },
    ])
  })

  test("lets a one-row bottom edge overwrite its top edge", () => {
    expect(frame(3, 1, ["top", "bottom"], { horizontal: "▀" })).toEqual(["▀▀▀"])
  })
})
