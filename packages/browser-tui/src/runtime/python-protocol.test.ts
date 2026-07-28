import { expect, test } from "bun:test"
import {
  boundPythonText,
  createPythonHostMessage,
  normalizePythonOutputByte,
  parsePythonHostMessage,
  parsePythonWorkerMessage,
  pythonLimits,
  pythonProtocolVersion,
} from "./python-protocol"

test("creates a sorted defensive Python workspace snapshot", () => {
  const source = new Uint8Array([1, 2, 3])
  const message = createPythonHostMessage({
    code: "print('ok')",
    files: [
      { path: "z.bin", data: source },
      { path: "a.txt", data: new Uint8Array([4]) },
    ],
  })
  source[0] = 9

  expect(message.files.map((file) => file.path)).toEqual(["a.txt", "z.bin"])
  expect([...new Uint8Array(message.files[1]!.data)]).toEqual([1, 2, 3])
  expect(parsePythonHostMessage(message)).toEqual(message)
})

test("rejects invalid or oversized Python source", () => {
  expect(() => createPythonHostMessage({ code: "before\0after" })).toThrow("Invalid Python source")
  expect(() => createPythonHostMessage({ code: "before\ud800after" })).toThrow("Invalid Python source")
  expect(() => createPythonHostMessage({ code: "x".repeat(pythonLimits.sourceBytes + 1) })).toThrow("exceeds 64 KiB")
})

test("preserves valid leading byte-order marks", () => {
  const message = createPythonHostMessage({
    code: "\uFEFFprint('ok')",
    files: [{ path: "\uFEFFvalue.py", data: new Uint8Array() }],
  })
  expect(message.code.startsWith("\uFEFF")).toBe(true)
  expect(message.files[0]?.path.startsWith("\uFEFF")).toBe(true)
  expect(boundPythonText(`\uFEFF${"x".repeat(20)}`, 12, "...").value.startsWith("\uFEFF")).toBe(true)
})

test("rejects unsafe, duplicate, sparse, and conflicting workspace paths", () => {
  const data = new Uint8Array()
  for (const path of ["", "/absolute", "../escape", "a\\b", "a//b", "a/./b", "control\nname"])
    expect(() => createPythonHostMessage({ code: "", files: [{ path, data }] })).toThrow(
      "Invalid Python workspace file path",
    )
  expect(() =>
    createPythonHostMessage({
      code: "",
      files: [
        { path: "same", data },
        { path: "same", data },
      ],
    }),
  ).toThrow("unique and sorted")
  expect(() =>
    createPythonHostMessage({
      code: "",
      files: [
        { path: "a", data },
        { path: "a-b", data },
        { path: "a/child", data },
      ],
    }),
  ).toThrow("conflicts with a file")

  const files = new Array(1)
  expect(() =>
    parsePythonHostMessage({ version: pythonProtocolVersion, type: "execute", code: "", files }),
  ).toThrow("Invalid Python workspace files")
})

test("enforces workspace file and aggregate limits", () => {
  expect(() =>
    createPythonHostMessage({
      code: "",
      files: [{ path: "large", data: new Uint8Array(pythonLimits.fileBytes + 1) }],
    }),
  ).toThrow("exceeds 2 MiB")
  expect(() =>
    createPythonHostMessage({
      code: "",
      files: Array.from({ length: 26 }, (_, index) => ({
        path: String(index).padStart(2, "0"),
        data: new Uint8Array(pythonLimits.fileBytes),
      })),
    }),
  ).toThrow("exceed 50 MiB")
  expect(() =>
    createPythonHostMessage({
      code: "",
      files: Array.from({ length: 3_000 }, (_, index) => ({
        path: `${String(index).padStart(4, "0")}-${"x".repeat(700)}`,
        data: new Uint8Array(),
      })),
    }),
  ).toThrow("paths exceed the aggregate browser limit")
  expect(() =>
    createPythonHostMessage({
      code: "",
      files: Array.from({ length: 1_000 }, (_, index) => ({
        path: [`root-${String(index).padStart(4, "0")}`, ...Array.from({ length: 100 }, () => "a"), "file"].join(
          "/",
        ),
        data: new Uint8Array(),
      })),
    }),
  ).toThrow("directory paths exceed the aggregate browser limit")
})

test("strictly parses bounded Python worker messages", () => {
  expect(parsePythonWorkerMessage({ version: pythonProtocolVersion, type: "ready" })).toEqual({
    version: pythonProtocolVersion,
    type: "ready",
  })
  expect(
    parsePythonWorkerMessage({
      version: pythonProtocolVersion,
      type: "result",
      ok: true,
      exitCode: 0,
      stdout: "ok",
      stderr: "",
      truncated: false,
    }),
  ).toMatchObject({ ok: true, stdout: "ok" })
  expect(() => parsePythonWorkerMessage({ version: 2, type: "ready" })).toThrow("Unsupported")
  expect(() => parsePythonWorkerMessage({ version: pythonProtocolVersion, type: "ready", extra: true })).toThrow(
    "unexpected fields",
  )
  expect(() =>
    parsePythonWorkerMessage({
      version: pythonProtocolVersion,
      type: "result",
      ok: true,
      exitCode: 0,
      stdout: "x".repeat(pythonLimits.outputBytes),
      stderr: "x",
      truncated: false,
    }),
  ).toThrow("exceeds 64 KiB")
})

test("truncates Python text without splitting UTF-8", () => {
  const result = boundPythonText("abc\u2603defgh", 9, "...")
  expect(result).toEqual({ value: "abc\u2603...", truncated: true })
  expect(new TextEncoder().encode(result.value).byteLength).toBe(9)
})

test("normalizes Emscripten signed output bytes", () => {
  expect(normalizePythonOutputByte(-30)).toBe(226)
  expect(normalizePythonOutputByte(-128)).toBe(128)
  expect(normalizePythonOutputByte(255)).toBe(255)
  expect(() => normalizePythonOutputByte(-129)).toThrow("Invalid Python output byte")
  expect(() => normalizePythonOutputByte(256)).toThrow("Invalid Python output byte")
})
