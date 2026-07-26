import { expect, test } from "bun:test"
import { fileURLToPath, pathToFileURL } from "../src/util/file-url"

test("converts POSIX paths without a runtime-specific URL helper", () => {
  const url = pathToFileURL("/work/a file#1.ts")

  expect(url.href).toBe("file:///work/a%20file%231.ts")
  expect(fileURLToPath(url)).toBe("/work/a file#1.ts")
})

test("converts Windows paths", () => {
  const url = pathToFileURL("C:\\work\\file.ts")

  expect(url.href).toBe("file:///C:/work/file.ts")
  expect(fileURLToPath(url)).toBe("C:\\work\\file.ts")
})
