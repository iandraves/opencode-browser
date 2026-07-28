import { expect, test } from "bun:test"
import createMicroPythonModule from "./fixtures/micropython.mjs"
import { micropythonFixture } from "./fixtures/micropython-metadata"
import {
  assertWasiMemoryPolicy,
  assertWasiTablePolicy,
  verifyWasiModuleBytes,
} from "./wasi-boundary"

test("the tracked MicroPython runtime matches its reviewed policy", async () => {
  const mjs = new Uint8Array(await Bun.file(new URL("./fixtures/micropython.mjs", import.meta.url)).arrayBuffer())
  const wasm = new Uint8Array(await Bun.file(new URL("./fixtures/micropython.wasm", import.meta.url)).arrayBuffer())
  expect(mjs.byteLength).toBe(micropythonFixture.mjs.byteLength)
  expect(new Bun.CryptoHasher("sha256").update(mjs).digest("hex")).toBe(micropythonFixture.mjs.sha256)
  await verifyWasiModuleBytes(wasm, micropythonFixture.wasm)
  assertWasiMemoryPolicy(wasm, micropythonFixture.wasm.memory)
  assertWasiTablePolicy(wasm, micropythonFixture.wasm.tables)
  const module = new WebAssembly.Module(wasm)
  expect(WebAssembly.Module.imports(module).map(({ module, name, kind }) => ({ module, name, kind }))).toEqual(
    [...micropythonFixture.wasm.allowedImports],
  )
  expect(WebAssembly.Module.exports(module).map(({ name, kind }) => ({ name, kind }))).toEqual(
    [...micropythonFixture.wasm.exports],
  )
})

test("MicroPython executes with exact output over a read-only workspace", async () => {
  const runtime = await createRuntime({
    "value.txt": new TextEncoder().encode("snowman: \u2603\n"),
    "asset.bin": new Uint8Array([0, 1, 254, 255]),
  })
  const result = execute(
    runtime,
    [
      "print(open('value.txt').read(), end='')",
      "print(list(open('asset.bin', 'rb').read()))",
      "try:",
      " open('value.txt', 'w')",
      "except Exception as error:",
      " print(type(error).__name__, error)",
      "try:",
      " open('created.txt', 'w')",
      "except Exception as error:",
      " print(type(error).__name__, error)",
      "import os",
      "print(hasattr(os, 'remove'), hasattr(os, 'rename'), hasattr(os, 'mkdir'))",
      "for name in ('js', 'jsffi', 'socket', 'network'):",
      " try:",
      "  __import__(name)",
      "  print(name, 'available')",
      " except ImportError:",
      "  print(name, 'blocked')",
      "print('unterminated', end='')",
    ].join("\n"),
  )

  expect(result.status).toBe(0)
  expect(result.stdout).toBe(
    "snowman: \u2603\n[0, 1, 254, 255]\nOSError 30\nOSError 30\nFalse False False\n" +
      "js blocked\njsffi blocked\nsocket blocked\nnetwork blocked\nunterminated",
  )
  expect(result.stderr).toBe("")
  expect(new TextDecoder().decode(runtime.module.FS.readFile("/workspace/value.txt"))).toBe("snowman: \u2603\n")

  const failed = execute(runtime, "print('before')\nraise ValueError('bad')")
  expect(failed.status).toBe(1)
  expect(failed.stdout).toBe("before\n")
  expect(failed.stderr).toContain("ValueError: bad")

  const exited = execute(runtime, "raise SystemExit((1 << 200) + 7)")
  expect(exited.status).toBe(0x107)
  expect(exited.stderr).toBe("")
})

async function createRuntime(files: Record<string, Uint8Array>) {
  const stdout: number[] = []
  const stderr: number[] = []
  const append = (target: number[]) => (value: number | Uint8Array) => {
    if (typeof value === "number") target.push(value)
    if (value instanceof Uint8Array) target.push(...value)
  }
  const wasmBinary = new Uint8Array(
    await Bun.file(new URL("./fixtures/micropython.wasm", import.meta.url)).arrayBuffer(),
  )
  const module = await createMicroPythonModule({ wasmBinary, stdout: append(stdout), stderr: append(stderr) })
  module._mp_opencode_init(2048, 8 * 1024 * 1024)
  module.FS.mkdir("/workspace", 0o700)
  Object.entries(files).forEach(([name, data]) => {
    module.FS.writeFile(`/workspace/${name}`, data)
    module.FS.chmod(`/workspace/${name}`, 0o444)
  })
  module.FS.chmod("/workspace", 0o555)
  module.FS.chdir("/workspace")
  return { module, stdout, stderr }
}

function execute(runtime: Awaited<ReturnType<typeof createRuntime>>, code: string) {
  runtime.stdout.length = 0
  runtime.stderr.length = 0
  const bytes = runtime.module.lengthBytesUTF8(code)
  const pointer = runtime.module._malloc(bytes + 1)
  runtime.module.stringToUTF8(code, pointer, bytes + 1)
  const status = runtime.module._mp_opencode_exec(pointer, bytes)
  runtime.module._free(pointer)
  return {
    status,
    stdout: new TextDecoder().decode(new Uint8Array(runtime.stdout)),
    stderr: new TextDecoder().decode(new Uint8Array(runtime.stderr)),
  }
}
