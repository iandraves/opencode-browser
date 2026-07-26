import { describe, expect, test } from "bun:test"
import { RuntimeStorage, type RuntimeState } from "./storage"

describe("RuntimeStorage provider preferences", () => {
  test("migrates legacy encrypted model metadata into deterministic preferences", async () => {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
    const values = new Map<string, unknown>()
    values.set("vault-key", key)
    values.set("state", {
      sessions: [],
      messages: [],
      credentials: [
        await encryptedCredential("google", "google-key", { model: "gemini-2.5-pro" }, key),
        await encryptedCredential(
          "anthropic",
          "anthropic-key",
          { model: "claude-sonnet-4-5", endpoint: "https://ignored.example" },
          key,
        ),
      ],
      files: [],
      sessionBaselines: [],
    })
    const storage = new RuntimeStorage({ database: Promise.resolve(memoryDatabase(values)) })

    await storage.initialize()

    expect(storage.snapshot().modelDefaults).toEqual([
      { providerID: "anthropic", modelID: "claude-sonnet-4-5" },
      { providerID: "google", modelID: "gemini-2.5-pro" },
    ])
    expect(storage.selectedModel()).toEqual({ providerID: "anthropic", modelID: "claude-sonnet-4-5" })
    expect(await storage.credential("google")).toEqual({ key: "google-key", metadata: {} })
    expect(await storage.credential("anthropic")).toEqual({
      key: "anthropic-key",
      metadata: { endpoint: "https://ignored.example" },
    })

    const state = values.get("state") as RuntimeState
    const payloads = await Promise.all(
      state.credentials.map((credential) => decryptedCredential(credential.providerID, credential, key)),
    )
    expect(payloads).toEqual([
      { key: "google-key", metadata: {} },
      { key: "anthropic-key", metadata: { endpoint: "https://ignored.example" } },
    ])
  })

  test("preserves preferences across reconnect and disconnect", async () => {
    const values = new Map<string, unknown>()
    const storage = new RuntimeStorage({ database: Promise.resolve(memoryDatabase(values)) })
    await storage.initialize()

    storage.setModelDefault("openai", "gpt-4.1-mini", true)
    await storage.setCredential("openai", "first-key", {})
    await storage.setCredential("openai", "replacement-key", {})

    expect(storage.connectedProviders()).toEqual(["openai"])
    expect(storage.modelDefault("openai")).toBe("gpt-4.1-mini")
    expect(storage.selectedModel()).toEqual({ providerID: "openai", modelID: "gpt-4.1-mini" })
    expect(await storage.credential("openai")).toEqual({ key: "replacement-key", metadata: {} })

    await storage.removeCredential("openai")
    expect(storage.connectedProviders()).toEqual([])
    expect(storage.modelDefault("openai")).toBe("gpt-4.1-mini")
    expect(storage.selectedModel()).toBeUndefined()

    await storage.setCredential("openai", "third-key", {})
    storage.setModelDefault("openai", storage.modelDefault("openai")!, true)
    await storage.save()
    expect(storage.selectedModel()).toEqual({ providerID: "openai", modelID: "gpt-4.1-mini" })
  })

  test("does not discard unreadable credentials while migrating", async () => {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
    const values = new Map<string, unknown>([
      ["vault-key", key],
      [
        "state",
        {
          sessions: [],
          messages: [],
          credentials: [{ providerID: "openai", iv: [1, 2, 3], data: [4, 5, 6] }],
          files: [],
          sessionBaselines: [],
        },
      ],
    ])
    const storage = new RuntimeStorage({ database: Promise.resolve(memoryDatabase(values)) })

    await expect(storage.initialize()).resolves.toBeUndefined()
    expect(storage.connectedProviders()).toEqual(["openai"])
    expect(storage.snapshot().credentials[0]).toEqual({ providerID: "openai", iv: [1, 2, 3], data: [4, 5, 6] })
  })
})

describe("RuntimeStorage session baselines", () => {
  test("compacts pre-delta baseline state during initialization", async () => {
    const values = new Map<string, unknown>([
      [
        "state",
        {
          sessions: [],
          messages: [],
          credentials: [],
          files: [{ path: "large.txt", content: "content", updated: 1 }],
          sessionBaselines: [
            { sessionID: "old-session", files: [{ path: "large.txt", content: "content", updated: 1 }] },
          ],
        },
      ],
    ])
    const storage = new RuntimeStorage({ database: Promise.resolve(memoryDatabase(values)) })

    await storage.initialize()

    expect(values.get("state")).toMatchObject({ version: 2, sessionBaselines: [] })
  })

  test("captures only files changed by a session", async () => {
    const storage = new RuntimeStorage({ database: Promise.resolve(memoryDatabase(new Map())) })
    await storage.initialize()
    storage.writeWorkspaceFile("existing.txt", "before")
    storage.ensureSessionBaseline("session-1")

    expect(storage.snapshot().sessionBaselines).toEqual([{ sessionID: "session-1", files: [] }])

    storage.captureSessionFile("session-1", "existing.txt")
    storage.writeWorkspaceFile("existing.txt", "after")
    storage.captureSessionFile("session-1", "created.txt")
    storage.writeWorkspaceFile("created.txt", "created")

    expect(storage.sessionDiff("session-1")).toMatchObject([
      { file: "created.txt", status: "added" },
      { file: "existing.txt", status: "modified" },
    ])
    expect(storage.snapshot().sessionBaselines[0]?.files).toEqual([
      { path: "created.txt", content: undefined },
      { path: "existing.txt", content: "before" },
    ])
  })

  test("resets session deltas when the user replaces the workspace", async () => {
    const storage = new RuntimeStorage({ database: Promise.resolve(memoryDatabase(new Map())) })
    await storage.initialize()
    storage.writeWorkspaceFile("before.txt", "before")
    storage.ensureSessionBaseline("session-1")

    storage.replaceWorkspaceFiles([{ path: "after.txt", content: "after", updated: 1 }])

    expect(storage.sessionDiff("session-1")).toEqual([])
    expect(storage.snapshot().sessionBaselines).toEqual([{ sessionID: "session-1", files: [] }])
  })
})

async function encryptedCredential(
  providerID: string,
  credential: string,
  metadata: Record<string, string>,
  key: CryptoKey,
) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: new TextEncoder().encode(`opencode-browser-credential:${providerID}:v1`),
    },
    key,
    new TextEncoder().encode(JSON.stringify({ key: credential, metadata })),
  )
  return { providerID, iv: [...iv], data: [...new Uint8Array(data)] }
}

async function decryptedCredential(providerID: string, credential: { iv: number[]; data: number[] }, key: CryptoKey) {
  const data = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: new Uint8Array(credential.iv),
      additionalData: new TextEncoder().encode(`opencode-browser-credential:${providerID}:v1`),
    },
    key,
    new Uint8Array(credential.data),
  )
  return JSON.parse(new TextDecoder().decode(data)) as unknown
}

function memoryDatabase(values: Map<string, unknown>) {
  return {
    transaction(_name: string, mode?: IDBTransactionMode) {
      const transaction = {
        error: null,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        objectStore() {
          return {
            get(key: string) {
              return memoryRequest(values.has(key) ? structuredClone(values.get(key)) : undefined)
            },
            put(value: unknown, key: string) {
              values.set(key, structuredClone(value))
              return memoryRequest(key, mode === "readwrite" ? transaction : undefined)
            },
          }
        },
      }
      return transaction
    },
    close() {},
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
