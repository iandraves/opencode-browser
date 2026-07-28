import { expect, test } from "bun:test"
import { safeCommandOutputText } from "./command-display"

test("bounds rendered command lines and escapes terminal controls", () => {
  const output = safeCommandOutputText(`start\u001b[31m\r${"\n".repeat(65_536)}end`)

  expect(output).toContain("start\\x1b[31m\n")
  expect(output).toContain("display limited to 4,000 lines")
  expect(output.split("\n").length).toBe(4001)
  expect(output).not.toContain("end")
})
