import { describe, expect, test } from "bun:test"
import { executeOutputPreview } from "../../../src/routes/session"

describe("Execute output preview", () => {
  test("shows successful completed output when there are no child calls", () => {
    expect(
      executeOutputPreview({
        output: "answer: 42",
        completed: true,
        childCalls: 0,
        error: false,
        width: 80,
      }),
    ).toBe("answer: 42")
  })

  test("keeps successful executions with child calls concise", () => {
    expect(
      executeOutputPreview({
        output: "child result",
        completed: true,
        childCalls: 1,
        error: false,
        width: 80,
      }),
    ).toBeUndefined()
  })

  test("preserves error output and strips terminal styling", () => {
    expect(
      executeOutputPreview({
        output: "\u001b[31mExecution failed\u001b[0m",
        completed: false,
        childCalls: 1,
        error: true,
        width: 80,
      }),
    ).toBe("Execution failed")
  })

  test("bounds successful output previews", () => {
    expect(
      executeOutputPreview({
        output: Array.from({ length: 8 }, (_, index) => `result ${index + 1}`).join("\n"),
        completed: true,
        childCalls: 0,
        error: false,
        width: 80,
      }),
    ).toBe("result 1\nresult 2\nresult 3\nresult 4\n…")
  })
})
