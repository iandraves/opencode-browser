export type BlobStoreBackend = "opfs" | "indexeddb"

export type BlobRef = {
  sha256: string
  size: number
}

export type BlobStore = {
  readonly backend: BlobStoreBackend
  put(ref: BlobRef, bytes: Uint8Array): Promise<void>
  get(ref: BlobRef): Promise<Uint8Array>
  keys(): Promise<string[]>
  delete(sha256: string): Promise<void>
}

export type BlobStoreFactory = {
  select(): Promise<BlobStore>
  open(backend: BlobStoreBackend): Promise<BlobStore>
}

type IterableFileSystemDirectoryHandle = FileSystemDirectoryHandle & {
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>
}

export class BlobNotFoundError extends Error {
  readonly name = "BlobNotFoundError"

  constructor(readonly sha256: string) {
    super(`Workspace blob is missing: ${sha256}`)
  }
}

export function createBlobRef(bytes: Uint8Array): BlobRef {
  return { sha256: sha256(bytes), size: bytes.byteLength }
}

export function verifyBlob(ref: BlobRef, bytes: Uint8Array) {
  if (!/^[0-9a-f]{64}$/.test(ref.sha256)) throw new Error(`Workspace blob has an invalid SHA-256: ${ref.sha256}`)
  if (!Number.isSafeInteger(ref.size) || ref.size < 0)
    throw new Error(`Workspace blob has an invalid size: ${ref.size}`)
  if (bytes.byteLength !== ref.size)
    throw new Error(
      `Workspace blob size mismatch for ${ref.sha256}: expected ${ref.size}, received ${bytes.byteLength}`,
    )
  const actual = sha256(bytes)
  if (actual !== ref.sha256)
    throw new Error(`Workspace blob SHA-256 mismatch: expected ${ref.sha256}, received ${actual}`)
}

export async function probeBlobStore(store: BlobStore) {
  const bytes = new TextEncoder().encode(`opencode-browser-blob-probe:${crypto.randomUUID()}`)
  const ref = createBlobRef(bytes)
  try {
    await store.put(ref, bytes)
    verifyBlob(ref, await store.get(ref))
    if (!(await store.keys()).includes(ref.sha256)) throw new Error("The probe blob was not returned by enumeration")
    await store.delete(ref.sha256)
    if ((await store.keys()).includes(ref.sha256)) throw new Error("The probe blob could not be deleted")
  } catch (error) {
    await store.delete(ref.sha256).catch(() => {})
    throw new BlobStoreCapabilityError(`Workspace blob storage capability probe failed for ${store.backend}`, {
      cause: error,
    })
  }
}

export class MemoryBlobStore implements BlobStore {
  private values = new Map<string, Uint8Array>()

  constructor(
    readonly backend: BlobStoreBackend = "opfs",
    values: ReadonlyMap<string, Uint8Array> = new Map(),
  ) {
    values.forEach((bytes, hash) => this.values.set(hash, bytes.slice()))
  }

  async put(ref: BlobRef, bytes: Uint8Array) {
    verifyBlob(ref, bytes)
    const existing = this.values.get(ref.sha256)
    if (existing && equalBytes(existing, bytes)) return
    this.values.set(ref.sha256, bytes.slice())
  }

  async get(ref: BlobRef) {
    const bytes = this.values.get(ref.sha256)
    if (!bytes) throw new BlobNotFoundError(ref.sha256)
    return bytes.slice()
  }

  async keys() {
    return [...this.values.keys()]
  }

  async delete(hash: string) {
    this.values.delete(hash)
  }

  snapshot() {
    return new Map([...this.values].map(([hash, bytes]) => [hash, bytes.slice()]))
  }
}

export function createMemoryBlobStoreFactory(store = new MemoryBlobStore()): BlobStoreFactory {
  return {
    async select() {
      return store
    },
    async open(backend) {
      if (backend !== store.backend) throw new Error(`Recorded workspace blob backend is unavailable: ${backend}`)
      return store
    },
  }
}

export function createBrowserBlobStoreFactory(
  database: Promise<IDBDatabase>,
  objectStoreName: string,
  options: { openOPFS?: () => Promise<BlobStore> } = {},
): BlobStoreFactory {
  const indexeddb = () => new IndexedDBBlobStore(database, objectStoreName)
  const browserOPFS = async () => {
    if (typeof navigator === "undefined" || !navigator.storage || typeof navigator.storage.getDirectory !== "function")
      throw new OPFSUnavailableError("OPFS is not supported by this browser")
    try {
      const root = await navigator.storage.getDirectory()
      const namespace = await root.getDirectoryHandle("opencode-browser-runtime", { create: true })
      return new OPFSBlobStore(await namespace.getDirectoryHandle("blobs-v1", { create: true }))
    } catch (error) {
      if (opfsUnavailable(error))
        throw new OPFSUnavailableError("OPFS is unavailable for this origin", { cause: error })
      throw error
    }
  }
  const opfs = options.openOPFS ?? browserOPFS
  return {
    async select() {
      try {
        const store = await opfs()
        await probeBlobStore(store)
        return store
      } catch (error) {
        if (error instanceof OPFSUnavailableError || error instanceof BlobStoreCapabilityError || opfsUnavailable(error))
          return indexeddb()
        throw error
      }
    },
    async open(backend) {
      if (backend === "indexeddb") return indexeddb()
      return opfs()
    },
  }
}

class OPFSUnavailableError extends Error {
  readonly name = "OPFSUnavailableError"
}

class BlobStoreCapabilityError extends Error {
  readonly name = "BlobStoreCapabilityError"
}

class OPFSBlobStore implements BlobStore {
  readonly backend = "opfs" as const

  constructor(private directory: FileSystemDirectoryHandle) {}

  async put(ref: BlobRef, bytes: Uint8Array) {
    verifyBlob(ref, bytes)
    const existing = await this.get(ref).catch((error: unknown) => {
      if (error instanceof BlobNotFoundError) return
      throw error
    })
    if (existing) {
      try {
        verifyBlob(ref, existing)
        if (equalBytes(existing, bytes)) return
      } catch {}
    }
    const file = await this.directory.getFileHandle(ref.sha256, { create: true })
    const writable = await file.createWritable()
    await writable.write(bytes.slice().buffer)
    await writable.close()
    verifyBlob(ref, await this.get(ref))
  }

  async get(ref: BlobRef) {
    try {
      const handle = await this.directory.getFileHandle(ref.sha256)
      return new Uint8Array(await (await handle.getFile()).arrayBuffer())
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") throw new BlobNotFoundError(ref.sha256)
      throw error
    }
  }

  async keys() {
    const values: string[] = []
    for await (const [name, handle] of (this.directory as IterableFileSystemDirectoryHandle).entries())
      if (handle.kind === "file") values.push(name)
    return values
  }

  async delete(hash: string) {
    try {
      await this.directory.removeEntry(hash)
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== "NotFoundError") throw error
    }
  }
}

class IndexedDBBlobStore implements BlobStore {
  readonly backend = "indexeddb" as const
  private prefix = "workspace-blob:v1:"

  constructor(
    private database: Promise<IDBDatabase>,
    private objectStoreName: string,
  ) {}

  async put(ref: BlobRef, bytes: Uint8Array) {
    verifyBlob(ref, bytes)
    const existing = await this.get(ref).catch((error: unknown) => {
      if (error instanceof BlobNotFoundError) return
      throw error
    })
    if (existing) {
      try {
        verifyBlob(ref, existing)
        if (equalBytes(existing, bytes)) return
      } catch {}
    }
    const database = await this.database
    const transaction = database.transaction(this.objectStoreName, "readwrite", { durability: "strict" })
    await Promise.all([
      idbRequest(transaction.objectStore(this.objectStoreName).put(bytes.slice(), this.key(ref.sha256))),
      transactionCompletion(transaction),
    ])
  }

  async get(ref: BlobRef) {
    const database = await this.database
    const value = await idbRequest<unknown>(
      database.transaction(this.objectStoreName).objectStore(this.objectStoreName).get(this.key(ref.sha256)),
    )
    if (value === undefined) throw new BlobNotFoundError(ref.sha256)
    if (value instanceof Uint8Array) return value.slice()
    if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0))
    throw new Error(`Workspace blob has an invalid IndexedDB value: ${ref.sha256}`)
  }

  async keys() {
    const database = await this.database
    const keys = await idbRequest<IDBValidKey[]>(
      database.transaction(this.objectStoreName).objectStore(this.objectStoreName).getAllKeys(),
    )
    return keys.flatMap((key) =>
      typeof key === "string" && key.startsWith(this.prefix) ? [key.slice(this.prefix.length)] : [],
    )
  }

  async delete(hash: string) {
    const database = await this.database
    const transaction = database.transaction(this.objectStoreName, "readwrite", { durability: "strict" })
    await Promise.all([
      idbRequest(transaction.objectStore(this.objectStoreName).delete(this.key(hash))),
      transactionCompletion(transaction),
    ])
  }

  private key(hash: string) {
    return `${this.prefix}${hash}`
  }
}

function idbRequest<T>(value: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    value.onsuccess = () => resolve(value.result)
    value.onerror = () => reject(value.error ?? new Error("IndexedDB request failed"))
  })
}

function transactionCompletion(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"))
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction was aborted"))
  })
}

function opfsUnavailable(error: unknown) {
  if (!(error instanceof DOMException)) return false
  return ["NotAllowedError", "NotSupportedError", "SecurityError", "UnknownError"].includes(error.name)
}

function equalBytes(left: Uint8Array, right: Uint8Array) {
  if (left.byteLength !== right.byteLength) return false
  return left.every((byte, index) => byte === right[index])
}

const constants = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
])

function sha256(bytes: Uint8Array) {
  const length = Math.ceil((bytes.byteLength + 9) / 64) * 64
  const padded = new Uint8Array(length)
  padded.set(bytes)
  padded[bytes.byteLength] = 0x80
  const bits = bytes.byteLength * 8
  const view = new DataView(padded.buffer)
  view.setUint32(length - 8, Math.floor(bits / 0x1_0000_0000))
  view.setUint32(length - 4, bits >>> 0)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const words = new Uint32Array(64)

  for (let offset = 0; offset < length; offset += 64) {
    for (let index = 0; index < 16; index++) words[index] = view.getUint32(offset + index * 4)
    for (let index = 16; index < 64; index++) {
      const left = words[index - 15]!
      const right = words[index - 2]!
      const s0 = rotateRight(left, 7) ^ rotateRight(left, 18) ^ (left >>> 3)
      const s1 = rotateRight(right, 17) ^ rotateRight(right, 19) ^ (right >>> 10)
      words[index] = (words[index - 16]! + s0 + words[index - 7]! + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let index = 0; index < 64; index++) {
      const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25)
      const choose = (e & f) ^ (~e & g)
      const temporary1 = (h + sum1 + choose + constants[index]! + words[index]!) >>> 0
      const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22)
      const majority = (a & b) ^ (a & c) ^ (b & c)
      const temporary2 = (sum0 + majority) >>> 0
      h = g
      g = f
      f = e
      e = (d + temporary1) >>> 0
      d = c
      c = b
      b = a
      a = (temporary1 + temporary2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((value) => value.toString(16).padStart(8, "0")).join("")
}

function rotateRight(value: number, count: number) {
  return (value >>> count) | (value << (32 - count))
}
