import { describe, expect, test } from "bun:test"
import {
  createBlobRef,
  createBrowserBlobStoreFactory,
  createMemoryBlobStoreFactory,
  MemoryBlobStore,
  probeBlobStore,
  type BlobStore,
  verifyBlob,
} from "./blob-store"

describe("workspace blob store", () => {
  test("creates standard SHA-256 content addresses", () => {
    expect(createBlobRef(new Uint8Array())).toEqual({
      sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      size: 0,
    })
    expect(createBlobRef(new TextEncoder().encode("abc"))).toEqual({
      sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      size: 3,
    })
  })

  test("matches Web Crypto across SHA-256 block boundaries", async () => {
    for (const length of [1, 55, 56, 63, 64, 65, 1_000]) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 31 + length) & 0xff)
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
      const expected = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("")
      expect(createBlobRef(bytes)).toEqual({ sha256: expected, size: length })
    }
  })

  test("rejects a size or digest mismatch", () => {
    const bytes = new TextEncoder().encode("content")
    const ref = createBlobRef(bytes)

    expect(() => verifyBlob({ ...ref, size: ref.size + 1 }, bytes)).toThrow("size mismatch")
    expect(() => verifyBlob({ ...ref, sha256: "0".repeat(64) }, bytes)).toThrow("SHA-256 mismatch")
  })

  test("keeps in-memory blobs immutable across reads and writes", async () => {
    const store = new MemoryBlobStore("opfs")
    const input = new Uint8Array([0, 1, 255])
    const ref = createBlobRef(input)

    await store.put(ref, input)
    input[0] = 9
    const first = await store.get(ref)
    first[1] = 9

    expect(await store.get(ref)).toEqual(new Uint8Array([0, 1, 255]))
  })

  test("fails when asked to reopen a different recorded backend", async () => {
    const factory = createMemoryBlobStoreFactory(new MemoryBlobStore("indexeddb"))

    await expect(factory.open("opfs")).rejects.toThrow("Recorded workspace blob backend is unavailable")
    expect((await factory.select()).backend).toBe("indexeddb")
  })

  test("namespaces fallback blobs inside the existing IndexedDB store", async () => {
    const values = new Map<IDBValidKey, unknown>([["state", { version: 2 }]])
    const factory = createBrowserBlobStoreFactory(Promise.resolve(memoryDatabase(values)), "runtime")
    const store = await factory.open("indexeddb")
    const bytes = new Uint8Array([0, 255])
    const ref = createBlobRef(bytes)

    await store.put(ref, bytes)

    expect(values.has("state")).toBe(true)
    expect(values.has(`workspace-blob:v1:${ref.sha256}`)).toBe(true)
    expect(await store.get(ref)).toEqual(bytes)
    expect(await store.keys()).toEqual([ref.sha256])

    await store.delete(ref.sha256)
    expect(values.has("state")).toBe(true)
    expect(await store.keys()).toEqual([])
  })

  test("aborts an active IndexedDB blob write transaction", async () => {
    const controlled = stalledBlobDatabase()
    const store = await createBrowserBlobStoreFactory(Promise.resolve(controlled.database), "runtime").open(
      "indexeddb",
    )
    const bytes = new TextEncoder().encode("cancelled")
    const ref = createBlobRef(bytes)
    const controller = new AbortController()

    const writing = store.put(ref, bytes, controller.signal)
    await controlled.started
    controller.abort()

    await expect(writing).rejects.toMatchObject({ name: "AbortError" })
    expect(controlled.aborts()).toBe(1)
    expect(controlled.values.has(`workspace-blob:v1:${ref.sha256}`)).toBe(false)
  })

  test("probes write, read, enumeration, and deletion without retaining the test blob", async () => {
    const memory = new MemoryBlobStore("opfs")

    await probeBlobStore(memory)

    expect(await memory.keys()).toEqual([])
  })

  test("rejects a backend that cannot enumerate its probe blob and cleans it up", async () => {
    const memory = new MemoryBlobStore("opfs")
    const store: BlobStore = {
      backend: "opfs",
      put: (ref, bytes) => memory.put(ref, bytes),
      get: (ref) => memory.get(ref),
      keys: async () => [],
      delete: (hash) => memory.delete(hash),
    }

    await expect(probeBlobStore(store)).rejects.toThrow("capability probe failed")
    expect(await memory.keys()).toEqual([])
  })

  test("bounds a capability probe whose backend never settles", async () => {
    let aborted = false
    const store: BlobStore = {
      backend: "opfs",
      put(_ref, _bytes, signal) {
        signal?.addEventListener("abort", () => (aborted = true), { once: true })
        return new Promise(() => {})
      },
      get: () => new Promise(() => {}),
      keys: () => new Promise(() => {}),
      delete: async () => {},
    }

    const error = await probeBlobStore(store, 10).catch((value: unknown) => value)

    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ name: "BlobStoreCapabilityError" })
    expect((error as Error & { cause: Error }).cause.message).toBe("Workspace blob opfs probe timed out after 10ms")
    expect(aborted).toBe(true)
  })

  test("probes initial selection but opens recorded OPFS without writing", async () => {
    const values = new Map<IDBValidKey, unknown>()
    const memory = new MemoryBlobStore("opfs")
    const incomplete: BlobStore = {
      backend: "opfs",
      put: (ref, bytes) => memory.put(ref, bytes),
      get: (ref) => memory.get(ref),
      keys: async () => [],
      delete: (hash) => memory.delete(hash),
    }
    const factory = createBrowserBlobStoreFactory(Promise.resolve(memoryDatabase(values)), "runtime", {
      openOPFS: async () => incomplete,
    })

    expect((await factory.select()).backend).toBe("indexeddb")
    expect(await factory.open("opfs")).toBe(incomplete)
    expect(await memory.keys()).toEqual([])
  })

  test("does not reinterpret arbitrary OPFS opener failures as unavailability", async () => {
    const factory = createBrowserBlobStoreFactory(Promise.resolve(memoryDatabase(new Map())), "runtime", {
      openOPFS: async () => {
        throw new Error("unexpected opener failure")
      },
    })

    await expect(factory.select()).rejects.toThrow("unexpected opener failure")
  })

  test("bounds OPFS acquisition while preserving initial fallback and recorded-backend failure", async () => {
    const factory = createBrowserBlobStoreFactory(Promise.resolve(memoryDatabase(new Map())), "runtime", {
      openOPFS: () => new Promise(() => {}),
      operationTimeoutMs: 10,
    })

    expect((await factory.select()).backend).toBe("indexeddb")
    await expect(factory.open("opfs")).rejects.toThrow("OPFS open timed out after 10ms")
  })

  test("falls back initially when WebKit reports transient OPFS unavailability", async () => {
    const failure = new DOMException("The operation failed for an unknown transient reason", "UnknownError")
    const factory = createBrowserBlobStoreFactory(Promise.resolve(memoryDatabase(new Map())), "runtime", {
      openOPFS: async () => {
        throw failure
      },
    })

    expect((await factory.select()).backend).toBe("indexeddb")
    await expect(factory.open("opfs")).rejects.toBe(failure)
  })
})

function memoryDatabase(values: Map<IDBValidKey, unknown>) {
  return {
    transaction(_name: string, mode?: IDBTransactionMode) {
      const transaction = {
        error: null,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        objectStore() {
          return {
            get(key: IDBValidKey) {
              return memoryRequest(values.get(key))
            },
            getAllKeys() {
              return memoryRequest([...values.keys()])
            },
            put(value: unknown, key: IDBValidKey) {
              values.set(key, structuredClone(value))
              return memoryRequest(key, mode === "readwrite" ? transaction : undefined)
            },
            delete(key: IDBValidKey) {
              values.delete(key)
              return memoryRequest(undefined, mode === "readwrite" ? transaction : undefined)
            },
          }
        },
      }
      return transaction
    },
  } as unknown as IDBDatabase
}

function memoryRequest<T>(result: T, transaction?: { oncomplete: (() => void) | null }) {
  const request = {
    result,
    error: null,
    onsuccess: null as (() => void) | null,
    onerror: null as (() => void) | null,
  }
  queueMicrotask(() => {
    request.onsuccess?.()
    if (transaction) queueMicrotask(() => transaction.oncomplete?.())
  })
  return request as unknown as IDBRequest<T>
}

function stalledBlobDatabase() {
  const values = new Map<IDBValidKey, unknown>()
  let start = () => {}
  const started = new Promise<void>((resolve) => {
    start = resolve
  })
  let aborts = 0
  const database = {
    transaction(_name: string, mode?: IDBTransactionMode) {
      if (mode !== "readwrite")
        return {
          objectStore: () => ({ get: (key: IDBValidKey) => memoryRequest(values.get(key)) }),
        }
      const transaction = {
        error: null,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        objectStore() {
          return {
            put() {
              start()
              return {
                result: undefined,
                error: null,
                onsuccess: null,
                onerror: null,
              } as unknown as IDBRequest<IDBValidKey>
            },
          }
        },
        abort() {
          aborts += 1
          queueMicrotask(() => transaction.onabort?.())
        },
      }
      return transaction
    },
  } as unknown as IDBDatabase
  return { database, values, started, aborts: () => aborts }
}
