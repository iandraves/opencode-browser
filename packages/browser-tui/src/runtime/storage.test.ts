import { describe, expect, test } from "bun:test"
import {
  createBlobRef,
  createMemoryBlobStoreFactory,
  MemoryBlobStore,
  type BlobStore,
  type BlobStoreFactory,
} from "./blob-store"
import { RuntimeStorage, type RuntimeState } from "./storage"

describe("RuntimeStorage initialization", () => {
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
    const storage = runtimeStorage(values)

    await storage.initialize()

    expect(storage.snapshot().version).toBe(3)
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
    const blobs = new MemoryBlobStore()
    const storage = runtimeStorage(values, blobs)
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

    const restored = runtimeStorage(values, blobs)
    await restored.initialize()
    expect(await restored.credential("openai")).toEqual({ key: "third-key", metadata: {} })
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
    const storage = runtimeStorage(values)

    await expect(storage.initialize()).resolves.toBeUndefined()
    expect(storage.connectedProviders()).toEqual(["openai"])
    expect(storage.snapshot().credentials[0]).toEqual({ providerID: "openai", iv: [1, 2, 3], data: [4, 5, 6] })
  })

  test("writes every v2 blob before publishing the v3 manifest", async () => {
    const events: string[] = []
    const values = new Map<string, unknown>([
      [
        "state",
        v2State({
          files: [{ path: "value.txt", content: "workspace", updated: 1 }],
          sessionBaselines: [{ sessionID: "session", files: [{ path: "value.txt", content: "baseline" }] }],
        }),
      ],
    ])
    const memory = new MemoryBlobStore("opfs")
    const store: BlobStore = {
      backend: "opfs",
      async put(ref, bytes) {
        events.push(`blob:${new TextDecoder().decode(bytes)}`)
        await memory.put(ref, bytes)
      },
      get: (ref) => memory.get(ref),
      keys: () => memory.keys(),
      delete: (hash) => memory.delete(hash),
    }
    const factory: BlobStoreFactory = { select: async () => store, open: async () => store }
    const storage = new RuntimeStorage({
      persistCredentials: false,
      database: Promise.resolve(memoryDatabase(values, (key) => key === "state" && events.push("manifest"))),
      blobStoreFactory: factory,
    })

    await storage.initialize()

    expect(events).toEqual(["blob:workspace", "blob:baseline", "manifest"])
    expect(values.get("state")).toMatchObject({ version: 3, blobStore: "opfs" })
  })

  test("deduplicates migrated blob references in first-seen order", async () => {
    const events: string[] = []
    const values = new Map<string, unknown>([
      [
        "state",
        v2State({
          files: [
            { path: "a.txt", content: "A", updated: 1 },
            { path: "b.txt", content: "B", updated: 1 },
          ],
          sessionBaselines: [
            {
              sessionID: "session",
              files: [
                { path: "a.txt", content: "A" },
                { path: "c.txt", content: "C" },
              ],
            },
          ],
        }),
      ],
    ])
    const memory = new MemoryBlobStore("opfs")
    const store: BlobStore = {
      backend: "opfs",
      async put(ref, bytes, signal) {
        events.push(`blob:${new TextDecoder().decode(bytes)}`)
        await memory.put(ref, bytes, signal)
      },
      get: (ref) => memory.get(ref),
      keys: () => memory.keys(),
      delete: (hash) => memory.delete(hash),
    }
    const storage = new RuntimeStorage({
      persistCredentials: false,
      database: Promise.resolve(memoryDatabase(values, (key) => key === "state" && events.push("manifest"))),
      blobStoreFactory: { select: async () => store, open: async () => store },
    })

    await storage.initialize()

    expect(events).toEqual(["blob:A", "blob:B", "blob:C", "manifest"])
  })

  test("preserves absent baselines separately from empty blobs during v2 migration", async () => {
    const values = new Map<string, unknown>([
      [
        "state",
        v2State({
          sessionBaselines: [
            {
              sessionID: "session",
              files: [
                { path: "absent.txt", content: undefined },
                { path: "empty.txt", content: "" },
              ],
            },
          ],
        }),
      ],
    ])
    const blobs = new MemoryBlobStore()
    const storage = runtimeStorage(values, blobs, false)

    await storage.initialize()

    expect(storage.snapshot().sessionBaselines[0]?.files).toEqual([
      { path: "absent.txt" },
      {
        path: "empty.txt",
        blob: {
          sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          size: 0,
        },
      },
    ])
    expect(storage.sessionDiff("session")).toMatchObject([
      { file: "empty.txt", status: "deleted", additions: 0, deletions: 0 },
    ])

    const restored = runtimeStorage(values, blobs, false)
    await restored.initialize()
    expect(restored.snapshot().sessionBaselines[0]?.files[0]).not.toHaveProperty("blob")
    expect(restored.snapshot().sessionBaselines[0]?.files[1]?.blob?.size).toBe(0)
  })

  test("compacts pre-delta legacy baselines", async () => {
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
    const storage = runtimeStorage(values)

    await storage.initialize()

    expect(values.get("state")).toMatchObject({ version: 3, sessionBaselines: [] })
  })

  test("reopens the recorded v3 backend without selecting a replacement", async () => {
    const values = new Map<string, unknown>([["state", emptyState("opfs")]])
    let selected = false
    const factory: BlobStoreFactory = {
      async select() {
        selected = true
        return new MemoryBlobStore("indexeddb")
      },
      async open(backend) {
        throw new Error(`recorded ${backend} backend unavailable`)
      },
    }
    const storage = new RuntimeStorage({
      persistCredentials: false,
      database: Promise.resolve(memoryDatabase(values)),
      blobStoreFactory: factory,
    })

    await expect(storage.initialize()).rejects.toThrow("recorded opfs backend unavailable")
    expect(selected).toBe(false)
  })

  test("rejects unknown versions and malformed v3 manifests", async () => {
    const unknown = runtimeStorage(new Map([["state", { version: 4 }]]))
    await expect(unknown.initialize()).rejects.toThrow("Unsupported browser runtime state version: 4")

    const malformed = runtimeStorage(new Map([["state", { ...emptyState(), blobStore: "cache-api" }]]))
    await expect(malformed.initialize()).rejects.toThrow("invalid blobStore backend")
  })

  test("verifies hydrated blob size and SHA-256 before becoming usable", async () => {
    const expected = new TextEncoder().encode("expected")
    const ref = createBlobRef(expected)
    const state = { ...emptyState(), files: [{ path: "value.txt", blob: ref, updated: 1 }] }
    const corrupted = new MemoryBlobStore("opfs", new Map([[ref.sha256, new TextEncoder().encode("corrupt!")]]))
    const storage = runtimeStorage(new Map([["state", state]]), corrupted, false)

    await expect(storage.initialize()).rejects.toThrow("SHA-256 mismatch")
  })

  test("bounds recorded blob hydration that never settles", async () => {
    const bytes = new TextEncoder().encode("expected")
    const ref = createBlobRef(bytes)
    const store: BlobStore = {
      backend: "opfs",
      put: async () => {},
      get: () => new Promise(() => {}),
      keys: async () => [],
      delete: async () => {},
    }
    const storage = new RuntimeStorage({
      persistCredentials: false,
      database: Promise.resolve(
        memoryDatabase(
          new Map([["state", { ...emptyState("opfs"), files: [{ path: "value.txt", blob: ref, updated: 1 }] }]]),
        ),
      ),
      blobStoreFactory: { select: async () => store, open: async () => store },
      blobOperationTimeoutMs: 10,
    })

    await expect(storage.initialize()).rejects.toThrow("Workspace blob opfs get timed out after 10ms")
  })

  test("removes orphan blobs after successful v3 hydration", async () => {
    const bytes = new TextEncoder().encode("reachable")
    const ref = createBlobRef(bytes)
    const orphan = createBlobRef(new TextEncoder().encode("orphan"))
    const blobs = new MemoryBlobStore(
      "opfs",
      new Map([
        [ref.sha256, bytes],
        [orphan.sha256, new TextEncoder().encode("orphan")],
      ]),
    )
    const state = { ...emptyState(), files: [{ path: "value.txt", blob: ref, updated: 1 }] }

    await runtimeStorage(new Map([["state", state]]), blobs, false).initialize()

    expect(await blobs.keys()).toEqual([ref.sha256])
  })

  test("collects recorded OPFS orphans before running the write capability probe", async () => {
    const reachableBytes = new TextEncoder().encode("reachable")
    const reachable = createBlobRef(reachableBytes)
    const orphanBytes = new TextEncoder().encode("orphan consuming the remaining quota")
    const orphan = createBlobRef(orphanBytes)
    const memory = new MemoryBlobStore(
      "opfs",
      new Map([
        [reachable.sha256, reachableBytes],
        [orphan.sha256, orphanBytes],
      ]),
    )
    const events: string[] = []
    const store: BlobStore = {
      backend: "opfs",
      async put(ref, bytes) {
        events.push(`put:${ref.sha256}`)
        if ((await memory.keys()).includes(orphan.sha256))
          throw new DOMException("Storage is full", "QuotaExceededError")
        await memory.put(ref, bytes)
      },
      async get(ref) {
        events.push(`get:${ref.sha256}`)
        return memory.get(ref)
      },
      async keys() {
        events.push("keys")
        return memory.keys()
      },
      async delete(hash) {
        events.push(`delete:${hash}`)
        await memory.delete(hash)
      },
    }
    const factory: BlobStoreFactory = {
      select: async () => {
        throw new Error("selection must not run for v3")
      },
      open: async () => store,
    }
    const storage = new RuntimeStorage({
      persistCredentials: false,
      database: Promise.resolve(
        memoryDatabase(
          new Map([
            ["state", { ...emptyState("opfs"), files: [{ path: "reachable.txt", blob: reachable, updated: 1 }] }],
          ]),
        ),
      ),
      blobStoreFactory: factory,
    })

    await storage.initialize()

    const hydrationRead = events.indexOf(`get:${reachable.sha256}`)
    const orphanDelete = events.indexOf(`delete:${orphan.sha256}`)
    const probeWrite = events.findIndex((event) => event.startsWith("put:"))
    expect(hydrationRead).toBeGreaterThan(-1)
    expect(orphanDelete).toBeGreaterThan(hydrationRead)
    expect(orphanDelete).toBeGreaterThan(-1)
    expect(probeWrite).toBeGreaterThan(orphanDelete)
    expect(await memory.keys()).toEqual([reachable.sha256])
  })

  test("rejects lone UTF-16 surrogates instead of replacing them during v2 migration", async () => {
    const file = runtimeStorage(
      new Map([["state", v2State({ files: [{ path: "invalid.txt", content: "\ud800", updated: 1 }] })]]),
      new MemoryBlobStore(),
      false,
    )
    const baseline = runtimeStorage(
      new Map([
        [
          "state",
          v2State({
            sessionBaselines: [{ sessionID: "session", files: [{ path: "invalid.txt", content: "\udc00" }] }],
          }),
        ],
      ]),
      new MemoryBlobStore(),
      false,
    )

    await expect(file.initialize()).rejects.toThrow("lone UTF-16 surrogate")
    await expect(baseline.initialize()).rejects.toThrow("lone UTF-16 surrogate")
  })
})

describe("RuntimeStorage binary workspace", () => {
  test("provides defensive byte APIs while text reads reject binary content", async () => {
    const storage = runtimeStorage(new Map(), new MemoryBlobStore(), false)
    await storage.initialize()
    const input = new Uint8Array([0, 1, 2, 255])

    storage.writeWorkspaceFileBytes("asset.bin", input)
    input[1] = 9
    const first = storage.readWorkspaceFileBytes("asset.bin")!
    first[2] = 9
    const snapshot = storage.workspaceFilesBytesInfo(["asset.bin"])[0]!
    snapshot.data[3] = 0

    expect(storage.readWorkspaceFileBytes("asset.bin")).toEqual(new Uint8Array([0, 1, 2, 255]))
    expect(storage.workspaceFilePaths()).toEqual(["asset.bin"])
    expect(snapshot).toMatchObject({ path: "asset.bin", binary: true })
    expect(storage.workspaceFileInfo("asset.bin")).toMatchObject({ size: 4, binary: true })
    expect(() => storage.workspaceFile("asset.bin")).toThrow("cannot be read as text")
    expect(() => storage.workspaceFiles()).toThrow("cannot be read as text")

    const replacement = new Uint8Array([0, 4, 5])
    storage.replaceWorkspaceFilesBytes([{ path: "replacement.bin", data: replacement, updated: 1 }])
    replacement[1] = 9
    expect(storage.readWorkspaceFileBytes("replacement.bin")).toEqual(new Uint8Array([0, 4, 5]))
  })

  test("enforces raw-byte limits and rejects invalid text before mutation", async () => {
    const storage = runtimeStorage(new Map(), new MemoryBlobStore(), false)
    await storage.initialize()

    expect(() => storage.writeWorkspaceFile("nul.txt", "before\0after")).toThrow("cannot be read as text")
    expect(storage.readWorkspaceFileBytes("nul.txt")).toBeUndefined()
    expect(() => storage.writeWorkspaceFileBytes("large.bin", new Uint8Array(2 * 1024 * 1024 + 1))).toThrow(
      "limited to 2 MiB",
    )
    expect(storage.readWorkspaceFileBytes("large.bin")).toBeUndefined()
    expect(() => storage.writeWorkspaceFile("surrogate.txt", "before\ud800after")).toThrow("lone UTF-16 surrogate")
    expect(storage.readWorkspaceFileBytes("surrogate.txt")).toBeUndefined()
    expect(() => storage.replaceWorkspaceFiles([{ path: "replacement.txt", content: "\udc00", updated: 1 }])).toThrow(
      "lone UTF-16 surrogate",
    )
  })

  test("counts empty-file diffs as zero lines", async () => {
    const storage = runtimeStorage(new Map(), new MemoryBlobStore(), false)
    await storage.initialize()
    storage.ensureSessionBaseline("session")
    storage.captureSessionFile("session", "empty.txt")
    storage.writeWorkspaceFile("empty.txt", "")

    expect(storage.sessionDiff("session")).toMatchObject([
      { file: "empty.txt", status: "added", additions: 0, deletions: 0 },
    ])
  })

  test("returns binary diff status without constructing a text patch", async () => {
    const storage = runtimeStorage(new Map(), new MemoryBlobStore(), false)
    await storage.initialize()
    storage.ensureSessionBaseline("session")
    storage.captureSessionFile("session", "asset.bin")
    storage.writeWorkspaceFileBytes("asset.bin", new Uint8Array([0, 255]))

    expect(storage.sessionDiff("session")).toEqual([{ file: "asset.bin", additions: 0, deletions: 0, status: "added" }])
  })

  test("retains baseline-only blobs during post-commit garbage collection", async () => {
    const blobs = new MemoryBlobStore()
    const storage = runtimeStorage(new Map(), blobs, false)
    await storage.initialize()
    storage.writeWorkspaceFile("value.txt", "before")
    storage.ensureSessionBaseline("session")
    storage.captureSessionFile("session", "value.txt")
    storage.writeWorkspaceFile("value.txt", "after")
    const orphan = createBlobRef(new TextEncoder().encode("orphan"))
    await blobs.put(orphan, new TextEncoder().encode("orphan"))

    await storage.save()

    const before = createBlobRef(new TextEncoder().encode("before"))
    const after = createBlobRef(new TextEncoder().encode("after"))
    expect((await blobs.keys()).toSorted()).toEqual([before.sha256, after.sha256].toSorted())

    storage.deleteSession("session")
    await storage.save()
    expect(await blobs.keys()).toEqual([after.sha256])
  })

  test("prunes historical revisions from the live cache after successful commits", async () => {
    const blobs = new MemoryBlobStore()
    const storage = runtimeStorage(new Map(), blobs, false)
    await storage.initialize()

    storage.writeWorkspaceFile("value.txt", "first")
    await storage.save()
    storage.writeWorkspaceFile("value.txt", "second")
    await storage.save()

    const cache = (storage as unknown as { cache: Map<string, Uint8Array> }).cache
    const second = createBlobRef(new TextEncoder().encode("second"))
    expect([...cache.keys()]).toEqual([second.sha256])
    expect(await blobs.keys()).toEqual([second.sha256])
  })
})

describe("RuntimeStorage persistence", () => {
  test("returns defensive snapshots and stores defensive mutator inputs", async () => {
    const values = new Map<string, unknown>()
    const storage = runtimeStorage(values, new MemoryBlobStore(), false)
    await storage.initialize()
    const session = storedSession()
    const message = storedMessage()

    storage.upsertSession(session)
    storage.upsertMessage(message)
    storage.setModelDefault("openai", "gpt-test", true)
    storage.writeWorkspaceFile("value.txt", "original")
    session.title = "Mutated input"
    const inputPart = message.parts[0]
    if (inputPart?.type === "text") inputPart.text = "Mutated input"
    const snapshot = storage.snapshot()
    snapshot.sessions[0]!.title = "Mutated snapshot"
    const snapshotPart = snapshot.messages[0]?.parts[0]
    if (snapshotPart?.type === "text") snapshotPart.text = "Mutated snapshot"
    snapshot.files[0]!.path = "mutated.txt"
    const messages = storage.messages("session")
    const listedPart = messages[0]?.parts[0]
    if (listedPart?.type === "text") listedPart.text = "Mutated messages result"
    const selected = storage.selectedModel()!
    selected.modelID = "mutated-model"

    expect(storage.snapshot().sessions[0]?.title).toBe("Original title")
    expect(storage.snapshot().messages[0]?.parts[0]).toMatchObject({ text: "Original message" })
    expect(storage.snapshot().files[0]?.path).toBe("value.txt")
    expect(storage.selectedModel()?.modelID).toBe("gpt-test")

    await storage.save()
    expect((values.get("state") as RuntimeState).sessions[0]?.title).toBe("Original title")
    expect((values.get("state") as RuntimeState).messages[0]?.parts[0]).toMatchObject({ text: "Original message" })
  })

  test("rolls back a failed session and message batch before a later save", async () => {
    const values = new Map<string, unknown>([["state", emptyState()]])
    const controlled = controlledDatabase(values)
    const storage = controlledStorage(controlled.database)
    await storage.initialize()
    storage.upsertSession(storedSession())
    storage.upsertMessage(storedMessage())

    const failed = storage.save()
    await waitFor(() => controlled.writes.length === 1)
    const later = storage.save()
    controlled.writes[0]!.fail()

    await expect(failed).rejects.toThrow("aborted")
    expect(storage.snapshot().sessions).toEqual([])
    expect(storage.snapshot().messages).toEqual([])

    await waitFor(() => controlled.writes.length === 2)
    controlled.writes[1]!.complete()
    await later
    expect((values.get("state") as RuntimeState).sessions).toEqual([])
    expect((values.get("state") as RuntimeState).messages).toEqual([])
  })

  test("rolls back failed session deletion before a later save", async () => {
    const original = {
      ...emptyState(),
      sessions: [storedSession()],
      messages: [storedMessage()],
      sessionBaselines: [{ sessionID: "session", files: [] }],
    }
    const values = new Map<string, unknown>([["state", original]])
    const controlled = controlledDatabase(values)
    const storage = controlledStorage(controlled.database)
    await storage.initialize()
    storage.deleteSession("session")

    const failed = storage.save()
    await waitFor(() => controlled.writes.length === 1)
    const later = storage.save()
    controlled.writes[0]!.fail()

    await expect(failed).rejects.toThrow("aborted")
    expect(storage.snapshot().sessions.map((session) => session.id)).toEqual(["session"])
    expect(storage.messages("session")).toHaveLength(1)

    await waitFor(() => controlled.writes.length === 2)
    controlled.writes[1]!.complete()
    await later
    expect((values.get("state") as RuntimeState).sessions.map((session) => session.id)).toEqual(["session"])
    expect((values.get("state") as RuntimeState).messages).toHaveLength(1)
  })

  test("rolls back a failed credential save before a later save", async () => {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
    const values = new Map<string, unknown>([
      ["state", emptyState()],
      ["vault-key", key],
    ])
    const controlled = controlledDatabase(values)
    const storage = new RuntimeStorage({
      database: Promise.resolve(controlled.database),
      blobStoreFactory: createMemoryBlobStoreFactory(),
    })
    await storage.initialize()

    const failed = storage.setCredential("openai", "secret", {})
    await waitFor(() => controlled.writes.length === 1)
    const later = storage.save()
    controlled.writes[0]!.fail()

    await expect(failed).rejects.toThrow("aborted")
    expect(storage.connectedProviders()).toEqual([])

    await waitFor(() => controlled.writes.length === 2)
    controlled.writes[1]!.complete()
    await later
    expect((values.get("state") as RuntimeState).credentials).toEqual([])
  })

  test("never durably half-connects an OpenAI-compatible provider", async () => {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
    const values = new Map<string, unknown>([
      ["state", emptyState()],
      ["vault-key", key],
    ])
    const controlled = controlledDatabase(values)
    const blobStoreFactory = createMemoryBlobStoreFactory()
    const storage = new RuntimeStorage({ database: Promise.resolve(controlled.database), blobStoreFactory })
    await storage.initialize()

    const connecting = storage.connectCredential(
      "openai-compatible",
      "secret",
      { endpoint: "https://example.com/v1/chat/completions" },
      "custom-model",
      true,
    )
    await waitFor(() => controlled.writes.length === 1)
    expect(storage.connectedProviders()).toEqual(["openai-compatible"])
    expect(storage.modelDefault("openai-compatible")).toBe("custom-model")
    expect(storage.selectedModel()).toEqual({ providerID: "openai-compatible", modelID: "custom-model" })
    controlled.writes[0]!.fail()

    await expect(connecting).rejects.toThrow("aborted")
    expect(storage.connectedProviders()).toEqual([])
    expect(storage.modelDefault("openai-compatible")).toBeUndefined()
    expect(storage.selectedModel()).toBeUndefined()

    const restarted = new RuntimeStorage({ database: Promise.resolve(controlled.database), blobStoreFactory })
    await restarted.initialize()
    expect(restarted.connectedProviders()).toEqual([])
    expect(restarted.modelDefault("openai-compatible")).toBeUndefined()
    expect(restarted.selectedModel()).toBeUndefined()

    const retried = restarted.connectCredential(
      "openai-compatible",
      "secret",
      { endpoint: "https://example.com/v1/chat/completions" },
      "custom-model",
      true,
    )
    await waitFor(() => controlled.writes.length === 2)
    controlled.writes[1]!.complete()
    await retried

    const persisted = values.get("state") as RuntimeState
    expect(persisted.credentials.map((credential) => credential.providerID)).toEqual(["openai-compatible"])
    expect(persisted.modelDefaults).toEqual([{ providerID: "openai-compatible", modelID: "custom-model" }])
    expect(persisted.selectedModel).toEqual({ providerID: "openai-compatible", modelID: "custom-model" })
    expect(await restarted.credential("openai-compatible")).toEqual({
      key: "secret",
      metadata: { endpoint: "https://example.com/v1/chat/completions" },
    })
  })

  test("rolls back provider disconnect and model reconciliation across restart", async () => {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
    const original = {
      ...emptyState(),
      credentials: [
        await encryptedCredential(
          "openai-compatible",
          "custom-secret",
          { endpoint: "https://example.com/v1/chat/completions" },
          key,
        ),
        await encryptedCredential("openai", "openai-secret", {}, key),
      ],
      modelDefaults: [
        { providerID: "openai-compatible", modelID: "custom-model" },
        { providerID: "openai", modelID: "old-model" },
      ],
      selectedModel: { providerID: "openai-compatible", modelID: "custom-model" },
    } satisfies RuntimeState
    const values = new Map<string, unknown>([
      ["state", original],
      ["vault-key", key],
    ])
    const controlled = controlledDatabase(values)
    const blobStoreFactory = createMemoryBlobStoreFactory()
    const storage = new RuntimeStorage({ database: Promise.resolve(controlled.database), blobStoreFactory })
    await storage.initialize()

    const disconnecting = storage.disconnectCredential(
      "openai-compatible",
      [{ providerID: "openai", modelID: "new-model" }],
      { providerID: "openai", modelID: "new-model" },
    )
    await waitFor(() => controlled.writes.length === 1)
    expect(storage.connectedProviders()).toEqual(["openai"])
    expect(storage.modelDefault("openai")).toBe("new-model")
    expect(storage.selectedModel()).toEqual({ providerID: "openai", modelID: "new-model" })
    controlled.writes[0]!.fail()

    await expect(disconnecting).rejects.toThrow("aborted")
    expect(storage.connectedProviders()).toEqual(["openai-compatible", "openai"])
    expect(storage.modelDefault("openai")).toBe("old-model")
    expect(storage.selectedModel()).toEqual({ providerID: "openai-compatible", modelID: "custom-model" })

    const restarted = new RuntimeStorage({ database: Promise.resolve(controlled.database), blobStoreFactory })
    await restarted.initialize()
    expect(restarted.connectedProviders()).toEqual(["openai-compatible", "openai"])
    expect(restarted.modelDefault("openai")).toBe("old-model")
    expect(restarted.selectedModel()).toEqual({ providerID: "openai-compatible", modelID: "custom-model" })

    const retried = restarted.disconnectCredential(
      "openai-compatible",
      [{ providerID: "openai", modelID: "new-model" }],
      { providerID: "openai", modelID: "new-model" },
    )
    await waitFor(() => controlled.writes.length === 2)
    controlled.writes[1]!.complete()
    await retried

    const persisted = values.get("state") as RuntimeState
    expect(persisted.credentials.map((credential) => credential.providerID)).toEqual(["openai"])
    expect(persisted.modelDefaults).toEqual([
      { providerID: "openai", modelID: "new-model" },
      { providerID: "openai-compatible", modelID: "custom-model" },
    ])
    expect(persisted.selectedModel).toEqual({ providerID: "openai", modelID: "new-model" })
  })

  test("rolls back writes and deletes when a workspace operation throws", async () => {
    const storage = runtimeStorage(new Map(), new MemoryBlobStore(), false)
    await storage.initialize()
    storage.writeWorkspaceFile("value.txt", "before")
    await storage.save()

    await expect(
      storage.commitWorkspaceMutation(() => {
        storage.writeWorkspaceFile("value.txt", "after")
        throw new Error("edit failed")
      }),
    ).rejects.toThrow("edit failed")
    expect(storage.workspaceFile("value.txt")?.content).toBe("before")

    await expect(
      storage.commitWorkspaceMutation(() => {
        storage.deleteWorkspaceFile("value.txt")
        throw new Error("delete failed")
      }),
    ).rejects.toThrow("delete failed")
    expect(storage.workspaceFile("value.txt")?.content).toBe("before")
  })

  test("aborts and rolls back the latest in-flight save", async () => {
    const values = new Map<string, unknown>([["state", emptyState()]])
    const controlled = controlledDatabase(values)
    const storage = controlledStorage(controlled.database)
    await storage.initialize()
    storage.writeWorkspaceFile("cancelled.txt", "content")
    const controller = new AbortController()

    const saving = storage.save(controller.signal)
    await waitFor(() => controlled.writes.length === 1)
    controller.abort()

    await expect(saving).rejects.toThrow("aborted")
    expect(storage.workspaceFile("cancelled.txt")).toBeUndefined()
    expect((values.get("state") as RuntimeState).files).toEqual([])
  })

  test("does not publish a manifest when a blob write is cancelled", async () => {
    const values = new Map<string, unknown>()
    let manifests = 0
    let started = false
    let aborted = false
    const memory = new MemoryBlobStore("opfs")
    const store: BlobStore = {
      backend: "opfs",
      put(_ref, _bytes, signal) {
        started = true
        return new Promise((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => {
              aborted = true
              reject(new DOMException("The operation was aborted", "AbortError"))
            },
            { once: true },
          )
        })
      },
      get: (ref) => memory.get(ref),
      keys: () => memory.keys(),
      delete: (hash) => memory.delete(hash),
    }
    const storage = new RuntimeStorage({
      persistCredentials: false,
      database: Promise.resolve(memoryDatabase(values, (key) => key === "state" && (manifests += 1))),
      blobStoreFactory: { select: async () => store, open: async () => store },
    })
    await storage.initialize()
    const durableManifests = manifests
    storage.writeWorkspaceFile("cancelled.txt", "content")
    const controller = new AbortController()

    const saving = storage.save(controller.signal)
    await waitFor(() => started)
    controller.abort()

    await expect(saving).rejects.toMatchObject({ name: "AbortError" })
    expect(aborted).toBe(true)
    expect(manifests).toBe(durableManifests)
    expect(storage.workspaceFile("cancelled.txt")).toBeUndefined()
    expect((values.get("state") as RuntimeState).files).toEqual([])
  })

  test("does not publish a manifest when a blob write reaches its deadline", async () => {
    const values = new Map<string, unknown>()
    let manifests = 0
    let finish = () => {}
    let started = false
    const memory = new MemoryBlobStore("opfs")
    const store: BlobStore = {
      backend: "opfs",
      put() {
        started = true
        return new Promise<void>((resolve) => {
          finish = resolve
        })
      },
      get: (ref) => memory.get(ref),
      keys: () => memory.keys(),
      delete: (hash) => memory.delete(hash),
    }
    const storage = new RuntimeStorage({
      persistCredentials: false,
      database: Promise.resolve(memoryDatabase(values, (key) => key === "state" && (manifests += 1))),
      blobStoreFactory: { select: async () => store, open: async () => store },
      blobOperationTimeoutMs: 10,
    })
    await storage.initialize()
    const durableManifests = manifests
    storage.writeWorkspaceFile("stalled.txt", "content")

    const saving = storage.save()
    await waitFor(() => started)
    await expect(saving).rejects.toThrow("Workspace blob opfs put timed out after 10ms")
    expect(manifests).toBe(durableManifests)
    expect(storage.workspaceFile("stalled.txt")).toBeUndefined()
    expect((values.get("state") as RuntimeState).files).toEqual([])

    finish()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(manifests).toBe(durableManifests)
  })

  test("bounds garbage collection without wedging later persistence", async () => {
    const values = new Map<string, unknown>()
    const memory = new MemoryBlobStore("opfs")
    const store: BlobStore = {
      backend: "opfs",
      put: (ref, bytes, signal) => memory.put(ref, bytes, signal),
      get: (ref, signal) => memory.get(ref, signal),
      keys: () => new Promise(() => {}),
      delete: (hash, signal) => memory.delete(hash, signal),
    }
    const storage = new RuntimeStorage({
      persistCredentials: false,
      database: Promise.resolve(memoryDatabase(values)),
      blobStoreFactory: { select: async () => store, open: async () => store },
      blobOperationTimeoutMs: 10,
    })

    await storage.initialize()
    storage.writeWorkspaceFile("first.txt", "first")
    await storage.save()
    storage.writeWorkspaceFile("second.txt", "second")
    await storage.save()

    expect(storage.workspaceFiles().map((file) => file.path)).toEqual(["first.txt", "second.txt"])
    expect((values.get("state") as RuntimeState).files.map((file) => file.path)).toEqual(["first.txt", "second.txt"])
  })

  test("does not let a later state save publish a cancelled workspace mutation", async () => {
    const values = new Map<string, unknown>([["state", emptyState()]])
    const controlled = controlledDatabase(values)
    const storage = controlledStorage(controlled.database)
    await storage.initialize()
    storage.writeWorkspaceFile("cancelled.txt", "cancelled")
    const controller = new AbortController()
    const workspace = storage.save(controller.signal)
    await waitFor(() => controlled.writes.length === 1)

    expect(() => storage.setModelDefault("openai", "gpt-test")).toThrow("persistence is in progress")
    controller.abort()

    await expect(workspace).rejects.toThrow("aborted")
    storage.setModelDefault("openai", "gpt-test")
    const state = storage.save()
    await waitFor(() => controlled.writes.length === 2)
    controlled.writes[1]!.complete()
    await state

    expect(storage.workspaceFiles()).toEqual([])
    expect((values.get("state") as RuntimeState).files).toEqual([])
    expect((values.get("state") as RuntimeState).modelDefaults).toEqual([{ providerID: "openai", modelID: "gpt-test" }])
  })

  test("rolls back a cancelled tool mutation before the next state save", async () => {
    const values = new Map<string, unknown>([
      ["state", { ...emptyState(), sessionBaselines: [{ sessionID: "session", files: [] }] }],
    ])
    const controlled = controlledDatabase(values)
    const blobs = new MemoryBlobStore()
    const storage = new RuntimeStorage({
      persistCredentials: false,
      database: Promise.resolve(controlled.database),
      blobStoreFactory: createMemoryBlobStoreFactory(blobs),
    })
    await storage.initialize()
    const controller = new AbortController()
    const workspace = storage.commitWorkspaceMutation(() => {
      storage.captureSessionFile("session", "cancelled.txt")
      return storage.writeWorkspaceFile("cancelled.txt", "cancelled")
    }, controller.signal)
    await waitFor(() => controlled.writes.length === 1)

    expect(() => storage.setModelDefault("openai", "gpt-test")).toThrow("persistence is in progress")
    await Promise.resolve()
    expect(controlled.writes).toHaveLength(1)
    controller.abort()
    await expect(workspace).rejects.toThrow("aborted")
    storage.setModelDefault("openai", "gpt-test")
    const state = storage.save()
    await waitFor(() => controlled.writes.length === 2)
    controlled.writes[1]!.complete()
    await state

    expect(storage.workspaceFiles()).toEqual([])
    expect(storage.snapshot().sessionBaselines).toEqual([{ sessionID: "session", files: [] }])
    expect(storage.modelDefault("openai")).toBe("gpt-test")
    expect((values.get("state") as RuntimeState).files).toEqual([])
    expect((values.get("state") as RuntimeState).modelDefaults).toEqual([{ providerID: "openai", modelID: "gpt-test" }])
    expect(await blobs.keys()).toEqual([])
  })

  test("rejects concurrent mutations and allows retry after persistence settles", async () => {
    const values = new Map<string, unknown>([["state", emptyState()]])
    const controlled = controlledDatabase(values)
    const storage = controlledStorage(controlled.database)
    await storage.initialize()
    storage.writeWorkspaceFile("first.txt", "first")
    const controller = new AbortController()
    const saving = storage.save(controller.signal)
    await waitFor(() => controlled.writes.length === 1)

    expect(() => storage.writeWorkspaceFile("later.txt", "later")).toThrow("persistence is in progress")
    controller.abort()

    await expect(saving).rejects.toThrow("aborted")
    expect(storage.workspaceFiles()).toEqual([])
    expect((values.get("state") as RuntimeState).files).toEqual([])

    storage.writeWorkspaceFile("later.txt", "later")
    const retry = storage.save()
    await waitFor(() => controlled.writes.length === 2)
    controlled.writes[1]!.complete()
    await retry
    expect(storage.workspaceFile("later.txt")?.content).toBe("later")
  })

  test("orders serialized endpoint mutations behind queued persistence", async () => {
    const values = new Map<string, unknown>([["state", emptyState()]])
    const controlled = controlledDatabase(values)
    const storage = controlledStorage(controlled.database)
    await storage.initialize()
    storage.setModelDefault("openai", "gpt-test")
    const first = storage.save()
    await waitFor(() => controlled.writes.length === 1)
    let mutated = false

    const endpoint = storage.commitStateMutation(() => {
      mutated = true
      storage.upsertSession(storedSession())
    })
    expect(mutated).toBe(false)

    controlled.writes[0]!.complete()
    await first
    await waitFor(() => controlled.writes.length === 2)
    expect(mutated).toBe(true)
    controlled.writes[1]!.complete()
    await endpoint
    expect((values.get("state") as RuntimeState).sessions.map((session) => session.id)).toEqual(["session"])
  })

  test("bounds manifest transactions that never settle", async () => {
    const values = new Map<string, unknown>([["state", emptyState()]])
    const controlled = controlledDatabase(values)
    const storage = new RuntimeStorage({
      persistCredentials: false,
      database: Promise.resolve(controlled.database),
      blobStoreFactory: createMemoryBlobStoreFactory(),
      transactionTimeoutMs: 10,
    })
    await storage.initialize()
    storage.writeWorkspaceFile("stalled.txt", "content")

    await expect(storage.save()).rejects.toThrow("timed out after 10ms")
    expect(storage.workspaceFile("stalled.txt")).toBeUndefined()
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

function storedSession(id = "session"): RuntimeState["sessions"][number] {
  return {
    id,
    slug: id,
    projectID: "browser",
    directory: "/workspace",
    title: "Original title",
    version: "test",
    time: { created: 1, updated: 1 },
  }
}

function storedMessage(sessionID = "session"): RuntimeState["messages"][number] {
  return {
    info: {
      id: "message",
      sessionID,
      role: "user",
      time: { created: 1 },
      agent: "build",
      model: { providerID: "openai", modelID: "gpt-test" },
    },
    parts: [{ id: "part", sessionID, messageID: "message", type: "text", text: "Original message" }],
  }
}

function runtimeStorage(values: Map<string, unknown>, blobs = new MemoryBlobStore(), persistCredentials = true) {
  return new RuntimeStorage({
    persistCredentials,
    database: Promise.resolve(memoryDatabase(values)),
    blobStoreFactory: createMemoryBlobStoreFactory(blobs),
  })
}

function controlledStorage(database: IDBDatabase) {
  return new RuntimeStorage({
    persistCredentials: false,
    database: Promise.resolve(database),
    blobStoreFactory: createMemoryBlobStoreFactory(),
  })
}

function emptyState(blobStore: "opfs" | "indexeddb" = "opfs"): RuntimeState {
  return {
    version: 3,
    blobStore,
    sessions: [],
    messages: [],
    credentials: [],
    modelDefaults: [],
    files: [],
    sessionBaselines: [],
  }
}

function v2State(overrides: Record<string, unknown> = {}) {
  return {
    version: 2,
    sessions: [],
    messages: [],
    credentials: [],
    modelDefaults: [],
    files: [],
    sessionBaselines: [],
    ...overrides,
  }
}

function memoryDatabase(values: Map<string, unknown>, onPut: (key: string) => void = () => {}) {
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
              onPut(key)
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

function controlledDatabase(values: Map<string, unknown>) {
  const writes: { complete(): void; fail(): void }[] = []
  const database = {
    transaction(_name: string, mode?: IDBTransactionMode) {
      if (mode !== "readwrite")
        return {
          objectStore: () => ({
            get: (key: string) => memoryRequest(values.has(key) ? structuredClone(values.get(key)) : undefined),
          }),
        }
      let pending: { key: string; value: unknown } | undefined
      let settled = false
      const transaction = {
        error: null,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        objectStore() {
          return {
            put(value: unknown, key: string) {
              pending = { key, value: structuredClone(value) }
              return memoryRequest(key)
            },
          }
        },
        abort() {
          if (settled) return
          settled = true
          queueMicrotask(() => transaction.onabort?.())
        },
      }
      writes.push({
        complete() {
          if (settled) return
          settled = true
          if (pending) values.set(pending.key, pending.value)
          queueMicrotask(() => transaction.oncomplete?.())
        },
        fail() {
          if (settled) return
          settled = true
          queueMicrotask(() => transaction.onabort?.())
        },
      })
      return transaction
    },
    close() {},
  } as unknown as IDBDatabase
  return { database, writes }
}

async function waitFor(check: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  throw new Error("Condition was not reached")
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
