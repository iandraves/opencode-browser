import { describe, expect, test } from "bun:test"
import {
  createWasiHostMessage,
  parseWasiHostMessage,
  parseWasiWorkerMessage,
  wasiLimits,
  wasiProtocolVersion,
} from "./wasi-protocol"

describe("browser WASI protocol", () => {
  test("copies and canonicalizes bounded execution input", () => {
    const stdin = new Uint8Array([1, 2, 3])
    const message = createWasiHostMessage({
      module: "smoke",
      args: ["alpha"],
      env: { ZED: "last", ALPHA: "first" },
      stdin,
    })
    stdin[0] = 9

    expect(message.args).toEqual(["alpha"])
    expect(message.env).toEqual([
      ["ALPHA", "first"],
      ["ZED", "last"],
    ])
    expect(message.files).toEqual([])
    expect([...new Uint8Array(message.stdin)]).toEqual([1, 2, 3])
    expect(parseWasiHostMessage(message)).toEqual(message)
  })

  test("rejects arguments, environment, stdin, and output beyond protocol bounds", () => {
    expect(() => createWasiHostMessage({ module: "smoke", args: ["x".repeat(wasiLimits.argumentBytes + 1)] })).toThrow(
      "WASI argument exceeds",
    )
    expect(() => createWasiHostMessage({ module: "smoke", env: { "NOT-VALID": "value" } })).toThrow(
      "Invalid WASI environment key",
    )
    expect(() =>
      createWasiHostMessage({ module: "smoke", stdin: new Uint8Array(wasiLimits.stdinBytes + 1) }),
    ).toThrow("WASI stdin exceeds")
    expect(() =>
      parseWasiWorkerMessage({
        version: wasiProtocolVersion,
        type: "result",
        exitCode: 0,
        stdout: "x".repeat(wasiLimits.stdoutBytes + 1),
        stderr: "",
        truncated: false,
      }),
    ).toThrow("Invalid WASI stdout")
  })

  test("rejects version mismatches and unexpected protocol fields", () => {
    expect(() => parseWasiWorkerMessage({ version: 2, type: "ready" })).toThrow("Unsupported WASI protocol version")
    expect(() => parseWasiWorkerMessage({ version: wasiProtocolVersion, type: "ready", extra: true })).toThrow(
      "unexpected fields",
    )
  })

  test("rejects sparse argument and environment arrays", () => {
    const base = {
      version: wasiProtocolVersion,
      type: "execute",
      module: "smoke",
      stdin: new ArrayBuffer(0),
      files: [],
    }
    expect(() => parseWasiHostMessage({ ...base, args: Array(1), env: [] })).toThrow("Invalid WASI argument")
    expect(() => parseWasiHostMessage({ ...base, args: [], env: Array(1) })).toThrow("Invalid WASI environment entry")
  })

  test("copies, sorts, and bounds workspace files", () => {
    const data = new Uint8Array([1, 2, 3])
    const message = createWasiHostMessage({
      module: "ripgrep",
      files: [
        { path: "z.txt", data },
        { path: "src/a.ts", data: new Uint8Array([4]) },
      ],
    })
    data[0] = 9

    expect(message.files.map((file) => file.path)).toEqual(["src/a.ts", "z.txt"])
    expect([...new Uint8Array(message.files[1]!.data)]).toEqual([1, 2, 3])
    expect(() =>
      parseWasiHostMessage({ ...message, files: [{ path: "../outside", data: new ArrayBuffer(0) }] }),
    ).toThrow("Invalid WASI workspace file path")
    expect(() =>
      createWasiHostMessage({
        module: "ripgrep",
        files: [{ path: "large.bin", data: new Uint8Array(wasiLimits.fileBytes + 1) }],
      }),
    ).toThrow("exceeds 2 MiB")
  })

  test("uses deterministic code-unit ordering for mixed-case paths", () => {
    const message = createWasiHostMessage({
      module: "ripgrep",
      files: [
        { path: "package.json", data: new Uint8Array() },
        { path: "README.md", data: new Uint8Array() },
        { path: "Z.txt", data: new Uint8Array() },
        { path: "a.txt", data: new Uint8Array() },
      ],
    })
    expect(message.files.map((file) => file.path)).toEqual(["README.md", "Z.txt", "a.txt", "package.json"])
    expect(() => parseWasiHostMessage(message)).not.toThrow()
  })

  test("accepts a prefixed maximum-length workspace path", () => {
    expect(() =>
      createWasiHostMessage({
        module: "ripgrep",
        files: [{ path: `00000000/${"a".repeat(1024)}`, data: new Uint8Array() }],
      }),
    ).not.toThrow()
    expect(() =>
      createWasiHostMessage({
        module: "ripgrep",
        files: [{ path: "\uFEFFleading.txt", data: new Uint8Array() }],
      }),
    ).not.toThrow()
  })

  test("bounds aggregate workspace path metadata", () => {
    expect(() =>
      createWasiHostMessage({
        module: "ripgrep",
        files: Array.from({ length: 3100 }, (_, index) => ({
          path: `${String(index).padStart(4, "0")}-${"x".repeat(690)}.txt`,
          data: new Uint8Array(),
        })),
      }),
    ).toThrow("paths exceed the aggregate browser limit")

    expect(() =>
      createWasiHostMessage({
        module: "ripgrep",
        files: Array.from({ length: 1000 }, (_, index) => ({
          path: `${String(index).padStart(4, "0")}/${`${"a/".repeat(99)}value.txt`}`,
          data: new Uint8Array(),
        })),
      }),
    ).toThrow("paths exceed the aggregate browser limit")
  })
})
