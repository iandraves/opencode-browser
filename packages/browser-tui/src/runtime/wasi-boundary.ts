export type WasiImportDescriptor = {
  module: string
  name: string
  kind: WebAssembly.ImportExportKind
}

export type WasiModuleIntegrity = {
  byteLength: number
  sha256: string
}

export type WasiMemoryPolicy = {
  initialPages: number
  maximumPages: number
}

export type WasiTablePolicy = {
  element: "funcref" | "externref"
  initialElements: number
  maximumElements: number
}

const wasmPageBytes = 64 * 1024
const maximumWasiModuleBytes = 16 * 1024 * 1024
const maximumWasiMemoryPages = 4096
const maximumWasiTables = 16
const maximumWasiTableElements = 65_536

export async function readWasiModuleResponse(response: Response, expectedByteLength: number) {
  assertWasiModuleByteLength(expectedByteLength)
  const reader = response.body?.getReader()
  if (!reader) throw new Error("WASI module response has no readable body")
  const bytes = new Uint8Array(expectedByteLength)
  let offset = 0
  let complete = false
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) {
        complete = true
        break
      }
      if (!next.value.byteLength) continue
      if (next.value.byteLength > bytes.byteLength - offset)
        throw new Error(`WASI module exceeded its pinned length of ${expectedByteLength} bytes`)
      bytes.set(next.value, offset)
      offset += next.value.byteLength
    }
  } finally {
    if (!complete) await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
  if (offset !== expectedByteLength)
    throw new Error(`WASI module length mismatch: expected ${expectedByteLength}, received ${offset}`)
  return bytes
}

export async function verifyWasiModuleBytes(bytes: Uint8Array, expected: WasiModuleIntegrity) {
  assertWasiModuleByteLength(expected.byteLength)
  if (bytes.byteLength !== expected.byteLength)
    throw new Error(`WASI module length mismatch: expected ${expected.byteLength}, received ${bytes.byteLength}`)
  if (!/^[a-f0-9]{64}$/.test(expected.sha256)) throw new Error("Invalid pinned WASI SHA-256 policy")
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice().buffer)
  const actual = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
  if (actual !== expected.sha256) throw new Error(`WASI module digest mismatch: expected ${expected.sha256}, received ${actual}`)
}

export function assertWasiMemoryPolicy(bytes: Uint8Array, expected: WasiMemoryPolicy) {
  if (
    !Number.isSafeInteger(expected.initialPages) ||
    expected.initialPages < 0 ||
    !Number.isSafeInteger(expected.maximumPages) ||
    expected.maximumPages < expected.initialPages ||
    expected.maximumPages > maximumWasiMemoryPages
  )
    throw new Error("Invalid pinned WASI memory policy")
  const actual = readDefinedMemory(bytes)
  if (!actual) throw new Error("WASI command must define exactly one bounded 32-bit memory")
  if (actual.initialPages !== expected.initialPages || actual.maximumPages !== expected.maximumPages)
    throw new Error(
      `WASI memory policy mismatch: expected ${expected.initialPages}-${expected.maximumPages} pages, ` +
        `received ${actual.initialPages}-${actual.maximumPages}`,
    )
}

export function assertWasiTablePolicy(bytes: Uint8Array, expected: readonly WasiTablePolicy[]) {
  if (expected.length > maximumWasiTables || expected.some(invalidTablePolicy))
    throw new Error("Invalid pinned WASI table policy")
  const actual = readDefinedTables(bytes, expected.length)
  actual.forEach((table, index) => {
    const policy = expected[index]
    if (
      table.element !== policy.element ||
      table.initialElements !== policy.initialElements ||
      table.maximumElements !== policy.maximumElements
    )
      throw new Error(`WASI table ${index} does not match its pinned policy`)
  })
}

export function assertWasiMemorySize(memory: WebAssembly.Memory, expected: WasiMemoryPolicy) {
  const bytes = memory.buffer.byteLength
  if (bytes < expected.initialPages * wasmPageBytes || bytes > expected.maximumPages * wasmPageBytes)
    throw new Error(`WASI memory exceeded its pinned ${expected.maximumPages * wasmPageBytes} byte limit`)
}

export function assertWasiModuleImports(module: WebAssembly.Module, allowed: readonly WasiImportDescriptor[]) {
  assertAllowedWasiImports(
    WebAssembly.Module.imports(module).map((item) => ({ module: item.module, name: item.name, kind: item.kind })),
    allowed,
  )
}

export function assertAllowedWasiImports(
  imports: readonly WasiImportDescriptor[],
  allowed: readonly WasiImportDescriptor[],
) {
  const policy = new Set(allowed.map(importKey))
  if (policy.size !== allowed.length) throw new Error("WASI import policy contains duplicate entries")
  const seen = new Set<string>()
  imports.forEach((item) => {
    const key = importKey(item)
    if (!policy.has(key)) throw new Error(`WASI import is not allowed: ${item.module}.${item.name} (${item.kind})`)
    if (seen.has(key)) throw new Error(`WASI module imports a capability more than once: ${item.module}.${item.name}`)
    seen.add(key)
  })
}

export function requireSameOriginWasiURL(value: string, base: string) {
  const url = new URL(value, base)
  const origin = new URL(base).origin
  if (!["http:", "https:"].includes(url.protocol) || url.origin !== origin || url.username || url.password)
    throw new Error("WASI module URL must be an uncredentialed same-origin HTTP(S) asset")
  return url
}

function assertWasiModuleByteLength(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > maximumWasiModuleBytes)
    throw new Error(`Invalid pinned WASI module length; maximum is ${maximumWasiModuleBytes} bytes`)
}

function findSection(bytes: Uint8Array, sectionID: number) {
  if (
    bytes.byteLength < 8 ||
    bytes[0] !== 0x00 ||
    bytes[1] !== 0x61 ||
    bytes[2] !== 0x73 ||
    bytes[3] !== 0x6d ||
    bytes[4] !== 0x01 ||
    bytes[5] !== 0x00 ||
    bytes[6] !== 0x00 ||
    bytes[7] !== 0x00
  )
    throw new Error("Invalid WASI WebAssembly header")
  let offset = 8
  while (offset < bytes.byteLength) {
    const id = bytes[offset]
    const size = readU32(bytes, offset + 1, bytes.byteLength)
    const start = size.offset
    const end = start + size.value
    if (end > bytes.byteLength) throw new Error("Invalid WASI WebAssembly section length")
    if (id === sectionID) return { start, end }
    offset = end
  }
}

function readDefinedMemory(bytes: Uint8Array) {
  const section = findSection(bytes, 5)
  if (!section) return
  const count = readU32(bytes, section.start, section.end)
  if (count.value !== 1) throw new Error("WASI command must define exactly one bounded 32-bit memory")
  const flags = readU32(bytes, count.offset, section.end)
  if (flags.value !== 1) throw new Error("WASI memory must declare a 32-bit, unshared maximum")
  const initial = readU32(bytes, flags.offset, section.end)
  const maximum = readU32(bytes, initial.offset, section.end)
  if (maximum.offset !== section.end) throw new Error("Invalid WASI memory section")
  return { initialPages: initial.value, maximumPages: maximum.value }
}

function readDefinedTables(bytes: Uint8Array, expectedCount: number) {
  const section = findSection(bytes, 4)
  if (!section) {
    if (expectedCount) throw new Error(`WASI table count mismatch: expected ${expectedCount}, received 0`)
    return []
  }
  const count = readU32(bytes, section.start, section.end)
  if (count.value !== expectedCount)
    throw new Error(`WASI table count mismatch: expected ${expectedCount}, received ${count.value}`)
  const result: WasiTablePolicy[] = []
  let offset = count.offset
  for (let index = 0; index < count.value; index++) {
    const reference = bytes[offset]
    if (reference !== 0x70 && reference !== 0x6f) throw new Error("WASI table must use a supported reference type")
    const flags = readU32(bytes, offset + 1, section.end)
    if (flags.value !== 1) throw new Error("WASI table must declare an unshared maximum")
    const initial = readU32(bytes, flags.offset, section.end)
    const maximum = readU32(bytes, initial.offset, section.end)
    result.push({
      element: reference === 0x70 ? "funcref" : "externref",
      initialElements: initial.value,
      maximumElements: maximum.value,
    })
    offset = maximum.offset
  }
  if (offset !== section.end) throw new Error("Invalid WASI table section")
  return result
}

function invalidTablePolicy(value: WasiTablePolicy) {
  return (
    !["funcref", "externref"].includes(value.element) ||
    !Number.isSafeInteger(value.initialElements) ||
    value.initialElements < 0 ||
    !Number.isSafeInteger(value.maximumElements) ||
    value.maximumElements < value.initialElements ||
    value.maximumElements > maximumWasiTableElements
  )
}

function readU32(bytes: Uint8Array, start: number, end: number) {
  let value = 0
  for (let index = 0; index < 5; index++) {
    const offset = start + index
    const byte = bytes[offset]
    if (offset >= end || byte === undefined || (index === 4 && byte > 0x0f))
      throw new Error("Invalid WASI WebAssembly integer")
    value += (byte & 0x7f) * 2 ** (index * 7)
    if (!(byte & 0x80)) return { value, offset: offset + 1 }
  }
  throw new Error("Invalid WASI WebAssembly integer")
}

function importKey(value: WasiImportDescriptor) {
  return `${value.module}\0${value.name}\0${value.kind}`
}
