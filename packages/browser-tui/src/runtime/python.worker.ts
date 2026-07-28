/// <reference lib="webworker" />

import createMicroPythonModule from "./fixtures/micropython.mjs"
import { micropythonFixture } from "./fixtures/micropython-metadata"
import micropythonWasmURL from "./fixtures/micropython.wasm?url"
import {
  assertWasiMemoryPolicy,
  assertWasiModuleImports,
  assertWasiTablePolicy,
  readWasiModuleResponse,
  requireSameOriginWasiURL,
  verifyWasiModuleBytes,
} from "./wasi-boundary"
import {
  boundPythonError,
  normalizePythonOutputByte,
  parsePythonHostMessage,
  pythonLimits,
  pythonProtocolVersion,
  type PythonWorkerMessage,
} from "./python-protocol"

const scope = self as DedicatedWorkerGlobalScope
const output = outputBuffer()
let started = false

const runtime = initialize()
void runtime.then(
  () => post({ version: pythonProtocolVersion, type: "ready" }),
  (error: unknown) =>
    terminal({ version: pythonProtocolVersion, type: "fatal", error: boundPythonError(errorMessage(error)) }),
)

scope.addEventListener("message", (event: MessageEvent<unknown>) => {
  if (started) {
    terminal({ version: pythonProtocolVersion, type: "fatal", error: "The Python worker accepts one execution" })
    return
  }
  started = true
  const parsed = attempt(() => parsePythonHostMessage(event.data))
  if ("error" in parsed) {
    terminal({ version: pythonProtocolVersion, type: "fatal", error: boundPythonError(parsed.error.message) })
    return
  }
  void runtime.then(
    (module) => execute(module, parsed.value),
    () => undefined,
  )
})

scope.addEventListener("messageerror", () =>
  terminal({ version: pythonProtocolVersion, type: "fatal", error: "The Python worker received unreadable data" }),
)

async function initialize() {
  const url = requireSameOriginWasiURL(micropythonWasmURL, scope.location.href)
  const response = await fetch(url, {
    cache: "force-cache",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  })
  if (!response.ok) throw new Error(`Failed to fetch the pinned MicroPython module (${response.status})`)
  requireSameOriginWasiURL(response.url || url.href, scope.location.href)
  const bytes = await readWasiModuleResponse(response, micropythonFixture.wasm.byteLength)
  await verifyWasiModuleBytes(bytes, micropythonFixture.wasm)
  assertWasiMemoryPolicy(bytes, micropythonFixture.wasm.memory)
  assertWasiTablePolicy(bytes, micropythonFixture.wasm.tables)
  const compiled = await WebAssembly.compile(bytes)
  assertWasiModuleImports(compiled, micropythonFixture.wasm.allowedImports)
  const module = await createMicroPythonModule({
    wasmBinary: bytes,
    stdout: (value) => output.write("stdout", value),
    stderr: (value) => output.write("stderr", value),
  })
  module._mp_opencode_init(pythonLimits.pystackWords, pythonLimits.heapBytes)
  return module
}

function execute(module: Awaited<ReturnType<typeof initialize>>, request: ReturnType<typeof parsePythonHostMessage>) {
  try {
    materializeWorkspace(module, request.files)
    const code = request.code.startsWith("\uFEFF") ? request.code.slice(1) : request.code
    const bytes = module.lengthBytesUTF8(code)
    if (bytes > pythonLimits.sourceBytes) throw new Error("Python source exceeded its validated size")
    const pointer = module._malloc(bytes + 1)
    if (!pointer) throw new Error("MicroPython could not allocate the source buffer")
    try {
      module.stringToUTF8(code, pointer, bytes + 1)
      post({ version: pythonProtocolVersion, type: "running" })
      const status = module._mp_opencode_exec(pointer, bytes)
      const captured = output.result()
      if (captured.truncated)
        return terminal({
          version: pythonProtocolVersion,
          type: "result",
          ok: false,
          exitCode: 1,
          error: "Python output exceeded the 64 KiB browser limit",
          ...captured,
        })
      if (status & 0x100) {
        const exitCode = status & 0xff
        if (exitCode === 0)
          return terminal({ version: pythonProtocolVersion, type: "result", ok: true, exitCode, ...captured })
        return terminal({
          version: pythonProtocolVersion,
          type: "result",
          ok: false,
          exitCode,
          error: boundPythonError(captured.stderr.trim() || `Python exited with status ${exitCode}`),
          ...captured,
        })
      }
      if (status !== 0)
        return terminal({
          version: pythonProtocolVersion,
          type: "result",
          ok: false,
          exitCode: 1,
          error: boundPythonError(captured.stderr.trim() || "Python execution failed"),
          ...captured,
        })
      terminal({ version: pythonProtocolVersion, type: "result", ok: true, exitCode: 0, ...captured })
    } finally {
      module._free(pointer)
    }
  } catch (error) {
    terminal({ version: pythonProtocolVersion, type: "fatal", error: boundPythonError(errorMessage(error)) })
  }
}

function materializeWorkspace(
  module: Awaited<ReturnType<typeof initialize>>,
  files: ReturnType<typeof parsePythonHostMessage>["files"],
) {
  module.FS.mkdir("/workspace", 0o700)
  const directories = new Set<string>()
  files.forEach((file) => {
    const parts = file.path.split("/")
    let path = "/workspace"
    for (let index = 0; index < parts.length - 1; index++) {
      path += `/${parts[index]}`
      directories.add(path)
    }
  })
  const ordered = [...directories]
  ordered.forEach((path) => module.FS.mkdir(path, 0o700))
  files.forEach((file) => {
    const path = `/workspace/${file.path}`
    module.FS.writeFile(path, new Uint8Array(file.data), { canOwn: true })
    module.FS.chmod(path, 0o444)
  })
  ordered.toReversed().forEach((path) => module.FS.chmod(path, 0o555))
  module.FS.chmod("/workspace", 0o555)
  module.FS.chdir("/workspace")
}

function outputBuffer() {
  const chunks = { stdout: [] as Uint8Array[], stderr: [] as Uint8Array[] }
  let size = 0
  let truncated = false
  return {
    write(name: keyof typeof chunks, value: number | Uint8Array) {
      const bytes = typeof value === "number" ? Uint8Array.of(normalizePythonOutputByte(value)) : Uint8Array.from(value)
      const remaining = pythonLimits.outputBytes - size
      if (bytes.byteLength > remaining) truncated = true
      const accepted = bytes.subarray(0, Math.max(0, remaining))
      if (accepted.byteLength) chunks[name].push(Uint8Array.from(accepted))
      size += accepted.byteLength
    },
    result(): { stdout: string; stderr: string; truncated: boolean } {
      return {
        stdout: decode(chunks.stdout, truncated),
        stderr: decode(chunks.stderr, truncated),
        truncated,
      }
    },
  }
}

function decode(chunks: Uint8Array[], allowIncomplete: boolean) {
  const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0)
  const bytes = new Uint8Array(size)
  chunks.reduce((offset, chunk) => {
    bytes.set(chunk, offset)
    return offset + chunk.byteLength
  }, 0)
  for (let removed = 0; removed <= (allowIncomplete ? 3 : 0); removed++) {
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes.subarray(0, bytes.byteLength - removed),
      )
    } catch {
      continue
    }
  }
  throw new Error("Python output was not valid UTF-8")
}

function attempt<T>(run: () => T): { value: T } | { error: Error } {
  try {
    return { value: run() }
  } catch (error) {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function post(message: PythonWorkerMessage) {
  scope.postMessage(message)
}

function terminal(message: PythonWorkerMessage) {
  post(message)
  scope.close()
}
