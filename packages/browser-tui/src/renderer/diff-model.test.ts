import { describe, expect, test } from "bun:test"
import { parseDiffModel } from "./diff-model"

const patch = [
  "--- a/example.ts",
  "+++ b/example.ts",
  "@@ -2,4 +2,5 @@",
  " context",
  "-old one",
  "-old two",
  "+new one",
  "+new two",
  "+new three",
  " tail",
  "@@ -20,1 +21,1 @@",
  "-before",
  "+after",
  "",
].join("\n")

describe("browser diff model", () => {
  test("builds source-aware unified rows without patch headers", () => {
    const model = parseDiffModel(patch)
    expect(model.error).toBeUndefined()
    expect(model.unified.map((row) => [row.type, row.lineNumber, row.content])).toEqual([
      ["context", 2, "context"],
      ["remove", 3, "old one"],
      ["remove", 4, "old two"],
      ["add", 3, "new one"],
      ["add", 4, "new two"],
      ["add", 5, "new three"],
      ["context", 6, "tail"],
      ["remove", 20, "before"],
      ["add", 21, "after"],
    ])
    expect(model.unified.flatMap((row, index) => (row.hunkStart ? [index] : []))).toEqual([0, 7])
  })

  test("aligns unequal remove/add groups in split view", () => {
    const model = parseDiffModel(patch)
    expect(model.split).toHaveLength(6)
    expect(model.split[1]).toMatchObject({
      left: { type: "remove", lineNumber: 3, content: "old one" },
      right: { type: "add", lineNumber: 3, content: "new one" },
    })
    expect(model.split[3]).toMatchObject({
      left: { type: "empty" },
      right: { type: "add", lineNumber: 5, content: "new three" },
    })
    expect(model.split.flatMap((row, index) => (row.hunkStart ? [index] : []))).toEqual([0, 5])
  })

  test("returns a safe empty model for malformed input", () => {
    const model = parseDiffModel("@@ invalid")
    expect(model.unified).toEqual([])
    expect(model.split).toEqual([])
  })
})
