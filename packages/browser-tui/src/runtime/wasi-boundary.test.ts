import { describe, expect, test } from "bun:test"
import {
  assertAllowedWasiImports,
  assertWasiMemoryPolicy,
  assertWasiTablePolicy,
  readWasiModuleResponse,
  verifyWasiModuleBytes,
} from "./wasi-boundary"

const fdWrite = [{ module: "wasi_snapshot_preview1", name: "fd_write", kind: "function" }] as const

describe("browser WASI boundary", () => {
  test("accepts only imports in the module-specific allowlist", () => {
    expect(() => assertAllowedWasiImports(fdWrite, fdWrite)).not.toThrow()
    expect(() =>
      assertAllowedWasiImports(
        [{ module: "wasi_snapshot_preview1", name: "path_open", kind: "function" }],
        fdWrite,
      ),
    ).toThrow("WASI import is not allowed")
    expect(() => assertAllowedWasiImports([...fdWrite, ...fdWrite], fdWrite)).toThrow(
      "imports a capability more than once",
    )
  })

  test("rejects a same-length module with a different SHA-256", async () => {
    await expect(
      verifyWasiModuleBytes(new Uint8Array([0, 97, 115, 109]), {
        byteLength: 4,
        sha256: "0".repeat(64),
      }),
    ).rejects.toThrow("WASI module digest mismatch")
  })

  test("stops reading a module response at its pinned byte length", async () => {
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([0, 1, 2]))
          controller.enqueue(new Uint8Array([3, 4]))
          controller.close()
        },
      }),
    )
    await expect(readWasiModuleResponse(response, 4)).rejects.toThrow("exceeded its pinned length")
  })

  test("requires one memory with the pinned declared maximum", () => {
    const unboundedMemory = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, 0, 1])
    expect(() => assertWasiMemoryPolicy(unboundedMemory, { initialPages: 1, maximumPages: 1 })).toThrow(
      "must declare a 32-bit, unshared maximum",
    )
  })

  test("requires pinned tables to declare a maximum", () => {
    const unboundedTable = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 4, 4, 1, 0x70, 0, 1])
    expect(() =>
      assertWasiTablePolicy(unboundedTable, [{ element: "funcref", initialElements: 1, maximumElements: 1 }]),
    ).toThrow("must declare an unshared maximum")
  })
})
