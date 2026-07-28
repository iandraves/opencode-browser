/// <reference lib="webworker" />

import {
  ConsoleStdout,
  Directory,
  File,
  OpenFile,
  PreopenDirectory,
  WASI,
  wasi,
  type Fd,
  type Inode,
} from "@bjorn3/browser_wasi_shim"
import {
  assertWasiMemoryPolicy,
  assertWasiMemorySize,
  assertWasiModuleImports,
  assertWasiTablePolicy,
  readWasiModuleResponse,
  requireSameOriginWasiURL,
  verifyWasiModuleBytes,
} from "./wasi-boundary"
import { wasiModuleSpec } from "./wasi-modules"
import {
  boundWasiError,
  parseWasiHostMessage,
  wasiLimits,
  wasiProtocolVersion,
  wasiUtf8Bytes,
  type WasiExecutionResult,
  type WasiWorkerMessage,
} from "./wasi-protocol"

const scope = self as DedicatedWorkerGlobalScope
let started = false

scope.addEventListener("message", (event: MessageEvent<unknown>) => {
  if (started) {
    terminal({ version: wasiProtocolVersion, type: "fatal", error: "The WASI worker accepts one execution" })
    return
  }
  started = true
  const parsed = attempt(() => parseWasiHostMessage(event.data))
  if ("error" in parsed) {
    terminal({ version: wasiProtocolVersion, type: "fatal", error: boundWasiError(parsed.error.message) })
    return
  }
  void run(parsed.value).then(
    (result) => terminal({ version: wasiProtocolVersion, type: "result", ...result }),
    (error: unknown) =>
      terminal({ version: wasiProtocolVersion, type: "fatal", error: boundWasiError(errorMessage(error)) }),
  )
})

scope.addEventListener("messageerror", () =>
  terminal({ version: wasiProtocolVersion, type: "fatal", error: "The WASI worker received unreadable data" }),
)

post({ version: wasiProtocolVersion, type: "ready" })

async function run(request: ReturnType<typeof parseWasiHostMessage>): Promise<WasiExecutionResult> {
  const spec = wasiModuleSpec(request.module)
  const url = requireSameOriginWasiURL(spec.url, scope.location.href)
  const response = await fetch(url, {
    cache: "force-cache",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  })
  if (!response.ok) throw new Error(`Failed to fetch the pinned WASI module (${response.status})`)
  requireSameOriginWasiURL(response.url || url.href, scope.location.href)
  const bytes = await readWasiModuleResponse(response, spec.byteLength)
  await verifyWasiModuleBytes(bytes, spec)
  assertWasiMemoryPolicy(bytes, spec.memory)
  assertWasiTablePolicy(bytes, spec.tables)

  const module = await WebAssembly.compile(bytes)
  assertWasiModuleImports(module, spec.allowedImports)
  const stdout = output("stdout", wasiLimits.stdoutBytes)
  const stderr = output("stderr", wasiLimits.stderrBytes)
  const args = [spec.command, ...request.args]
  let guestMemory: WebAssembly.Memory | undefined
  const fds: Fd[] = [new OpenFile(new File(request.stdin, { readonly: true })), stdout.fd, stderr.fd]
  if (request.module === "ripgrep") fds.push(new PreopenDirectory(".", workspaceTree(request.files)))
  const runtime = new WASI(
    args,
    request.env.map(([key, value]) => `${key}=${value}`),
    fds,
    { debug: false },
  )
  const pathOpen = runtime.wasiImport.path_open
  runtime.wasiImport.path_open = (
    fd: number,
    dirflags: number,
    pathPointer: number,
    pathLength: number,
    oflags: number,
    rightsBase: bigint,
    rightsInheriting: bigint,
    fdFlags: number,
    openedFD: number,
  ) => {
    if (oflags & (wasi.OFLAGS_CREAT | wasi.OFLAGS_TRUNC)) return wasi.ERRNO_PERM
    return pathOpen(fd, dirflags, pathPointer, pathLength, oflags, rightsBase, rightsInheriting, fdFlags, openedFD)
  }
  // browser_wasi_shim 0.4.2 counts UTF-16 code units here but writes UTF-8 in args_get.
  runtime.wasiImport.args_sizes_get = (countPointer: number, sizePointer: number) => {
    if (!guestMemory) throw new Error("WASI argument memory is unavailable")
    const view = new DataView(guestMemory.buffer)
    view.setUint32(countPointer, args.length, true)
    view.setUint32(sizePointer, args.reduce((total, argument) => total + wasiUtf8Bytes(argument) + 1, 0), true)
    return 0
  }
  const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: runtime.wasiImport })
  const memory = instance.exports.memory
  const start = instance.exports._start
  if (!(memory instanceof WebAssembly.Memory) || typeof start !== "function")
    throw new Error("WASI command must export memory and _start")
  guestMemory = memory
  assertWasiMemorySize(memory, spec.memory)
  const exitCode = runtime.start({ exports: { memory, _start: () => start() } })
  assertWasiMemorySize(memory, spec.memory)
  return {
    exitCode,
    stdout: stdout.text(),
    stderr: stderr.text(),
    truncated: stdout.truncated() || stderr.truncated(),
  }
}

function workspaceTree(files: ReturnType<typeof parseWasiHostMessage>["files"]) {
  const root = new Map<string, Inode>()
  files.forEach((file) => {
    const parts = file.path.split("/")
    const name = parts.pop()!
    const directory = parts.reduce((entries, part) => {
      const existing = entries.get(part)
      if (existing instanceof File) throw new Error(`WASI workspace path conflicts with a file: ${file.path}`)
      if (existing instanceof Directory) return existing.contents
      const child = new Directory(new Map())
      entries.set(part, child)
      return child.contents
    }, root)
    if (directory.has(name)) throw new Error(`WASI workspace path conflicts with a directory: ${file.path}`)
    directory.set(name, new File(file.data, { readonly: true }))
  })
  return root
}

function output(name: "stdout" | "stderr", limit: number) {
  const bytes = new Uint8Array(limit)
  let size = 0
  let truncated = false
  return {
    fd: new ConsoleStdout((chunk) => {
      if (!chunk.byteLength) return
      const remaining = limit - size
      if (chunk.byteLength > remaining) truncated = true
      const accepted = chunk.subarray(0, Math.max(0, remaining))
      if (accepted.byteLength) bytes.set(accepted, size)
      size += accepted.byteLength
    }),
    text() {
      for (let removed = 0; removed <= (truncated ? 3 : 0); removed++) {
        try {
          return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, size - removed))
        } catch {
          continue
        }
      }
      throw new Error(`WASI ${name} was not valid UTF-8`)
    },
    truncated() {
      return truncated
    },
  }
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

function post(message: WasiWorkerMessage) {
  scope.postMessage(message)
}

function terminal(message: WasiWorkerMessage) {
  post(message)
  scope.close()
}
