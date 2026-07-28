import { describe, expect, test } from "bun:test"
import {
  boundJavaScriptText,
  javascriptLimits,
  projectJavaScriptToolInput,
  utf8Bytes,
} from "./javascript-protocol"

describe("browser JavaScript protocol", () => {
  test("bounds output by UTF-8 bytes without splitting a code point", () => {
    const result = boundJavaScriptText("start-" + "\u{1F642}".repeat(100), 64)

    expect(result.truncated).toBe(true)
    expect(result.value).toEndWith("\n... output truncated ...")
    expect(result.value).not.toContain("\uFFFD")
    expect(utf8Bytes(result.value)).toBeLessThanOrEqual(64)
  })

  test("leaves bounded output unchanged", () => {
    expect(boundJavaScriptText("result", 64)).toEqual({ value: "result", truncated: false })
  })

  test("projects identifying child-tool fields without exposing persisted content", () => {
    const input = {
      filePath: "src/index.html",
      path: "src",
      pattern: "needle",
      include: "*.html",
      offset: 10,
      limit: 20,
      replaceAll: true,
      content: "private".repeat(2_000),
      oldString: "secret-before",
      newString: "secret-after",
      extra: "not identifying",
    }

    expect(utf8Bytes(JSON.stringify(input))).toBeGreaterThan(javascriptLimits.toolMetadataInputBytes)
    expect(projectJavaScriptToolInput(input)).toEqual({
      filePath: "src/index.html",
      path: "src",
      pattern: "needle",
      include: "*.html",
      offset: 10,
      limit: 20,
      replaceAll: true,
    })
  })
})
