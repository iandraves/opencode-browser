import type { TuiPersistence } from "@opencode-ai/tui/context/persistence"

const databaseName = "opencode-browser-tui"
const storeName = "files"

function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(storeName)) request.result.createObjectStore(storeName)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error("Failed to open browser TUI storage"))
  })
}

async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await database()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, mode)
    const request = run(tx.objectStore(storeName))
    let result: T
    request.onsuccess = () => (result = request.result)
    tx.oncomplete = () => {
      db.close()
      resolve(result)
    }
    tx.onerror = () => {
      db.close()
      reject(tx.error ?? request.error ?? new Error("Browser TUI storage transaction failed"))
    }
    tx.onabort = () => {
      db.close()
      reject(tx.error ?? request.error ?? new Error("Browser TUI storage transaction was aborted"))
    }
  })
}

async function append(filePath: string, content: string) {
  const db = await database()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite")
    const store = tx.objectStore(storeName)
    const request = store.get(filePath)
    request.onsuccess = () => {
      store.put((typeof request.result === "string" ? request.result : "") + content, filePath)
    }
    tx.oncomplete = () => {
      db.close()
      resolve()
    }
    tx.onerror = () => {
      db.close()
      reject(tx.error ?? request.error ?? new Error("Browser TUI storage transaction failed"))
    }
    tx.onabort = () => {
      db.close()
      reject(tx.error ?? request.error ?? new Error("Browser TUI storage transaction was aborted"))
    }
  })
}

const queues = new Map<string, Promise<unknown>>()

export const persistence: TuiPersistence = {
  async readText(filePath) {
    const value = await transaction("readonly", (store) => store.get(filePath))
    if (typeof value !== "string") throw new Error(`File not found: ${filePath}`)
    return value
  },
  async readJson<T>(filePath: string) {
    return JSON.parse(await this.readText(filePath)) as T
  },
  async writeText(filePath, content) {
    await transaction("readwrite", (store) => store.put(content, filePath))
  },
  async appendText(filePath, content) {
    await append(filePath, content)
  },
  async writeJson(filePath, value) {
    await this.writeText(filePath, JSON.stringify(value))
  },
  async withLock<T>(key: string, task: () => Promise<T>) {
    if (navigator.locks) return navigator.locks.request(key, task)
    const previous = queues.get(key) ?? Promise.resolve()
    const current = previous.catch(() => undefined).then(task)
    queues.set(key, current)
    return current.finally(() => {
      if (queues.get(key) === current) queues.delete(key)
    })
  },
}
