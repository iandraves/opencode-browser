import type { AssistantMessage, Message, Part, Session, SnapshotFileDiff } from "@opencode-ai/sdk/v2/client"
import {
  createBlobRef,
  createBrowserBlobStoreFactory,
  probeBlobStore,
  verifyBlob,
  type BlobRef,
  type BlobStore,
  type BlobStoreBackend,
  type BlobStoreFactory,
} from "./blob-store"
import {
  BinaryWorkspaceFileError,
  decodeWorkspaceText,
  encodeWorkspaceText,
  encodeWorkspaceUtf8,
  normalizeWorkspacePath,
  type WorkspaceByteFile,
  type WorkspaceFile,
  type WorkspaceFileInfo,
} from "./workspace"

export type CredentialMetadata = {
  endpoint?: string
}

export type ModelPreference = {
  providerID: string
  modelID: string
}

type EncryptedCredential = {
  providerID: string
  iv: number[]
  data: number[]
}

export type StoredMessage = {
  info: Message
  parts: Part[]
}

export type WorkspaceBlobFile = {
  path: string
  blob: BlobRef
  updated: number
}

export type SessionBaselineFile = {
  path: string
  blob?: BlobRef
}

export type RuntimeState = {
  version: 3
  blobStore: BlobStoreBackend
  sessions: Session[]
  messages: StoredMessage[]
  credentials: EncryptedCredential[]
  modelDefaults: ModelPreference[]
  selectedModel?: ModelPreference
  files: WorkspaceBlobFile[]
  sessionBaselines: { sessionID: string; files: SessionBaselineFile[] }[]
}

type RuntimeStorageOptions = {
  persistCredentials?: boolean
  database?: Promise<IDBDatabase>
  blobStoreFactory?: BlobStoreFactory
  blobOperationTimeoutMs?: number
  transactionTimeoutMs?: number
}

type Checkpoint = {
  state: RuntimeState
  manifest: RuntimeState
  cache: Map<string, Uint8Array>
}

const databaseName = "opencode-browser-runtime"
const objectStoreName = "runtime"
const stateKey = "state"
const vaultKey = "vault-key"
const blobAbortCleanupMs = 250
const blobOperationTimeoutMs = 10_000
const transactionTimeoutMs = 10_000
const maxFileBytes = 2 * 1024 * 1024
const maxWorkspaceBytes = 50 * 1024 * 1024
const maxWorkspaceFiles = 10_000

function request<T>(value: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    value.onsuccess = () => resolve(value.result)
    value.onerror = () => reject(value.error ?? new Error("IndexedDB request failed"))
  })
}

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const value = indexedDB.open(databaseName, 1)
    value.onupgradeneeded = () => {
      if (!value.result.objectStoreNames.contains(objectStoreName)) value.result.createObjectStore(objectStoreName)
    }
    value.onsuccess = () => resolve(value.result)
    value.onerror = () => reject(value.error ?? new Error("Failed to open the browser runtime database"))
    value.onblocked = () => reject(new Error("The browser runtime database is open in another incompatible tab"))
  })
}

export class RuntimeStorage {
  private database: Promise<IDBDatabase>
  private blobStoreFactory: BlobStoreFactory
  private blobStore: BlobStore | undefined
  private state = initialState("indexeddb")
  private cache = new Map<string, Uint8Array>()
  private checkpoint: Checkpoint = {
    state: structuredClone(this.state),
    manifest: structuredClone(this.state),
    cache: new Map(),
  }
  private key: CryptoKey | undefined
  private saving = Promise.resolve()
  private queuedSaves = 0
  private stateTransaction = false
  private stateDraft: RuntimeState | undefined
  private revision = 0

  constructor(private options: RuntimeStorageOptions = {}) {
    this.database = options.database ?? openDatabase()
    this.blobStoreFactory =
      options.blobStoreFactory ??
      createBrowserBlobStoreFactory(this.database, objectStoreName, {
        operationTimeoutMs: options.blobOperationTimeoutMs ?? blobOperationTimeoutMs,
      })
  }

  async initialize() {
    const database = await this.database
    const saved = await request<unknown>(
      database.transaction(objectStoreName).objectStore(objectStoreName).get(stateKey),
    )
    const source = runtimeStateSource(saved)
    let strippedCredentials = false

    if (source === "v3") {
      const durable = runtimeStateV3(saved)
      this.blobStore = await this.blobStoreFactory.open(durable.blobStore)
      if (this.blobStore.backend !== durable.blobStore)
        throw new Error(
          `Recorded workspace blob backend reopened as ${this.blobStore.backend}, expected ${durable.blobStore}`,
        )
      this.cache = await hydrateBlobCache(
        durable,
        this.blobStore,
        this.options.blobOperationTimeoutMs ?? blobOperationTimeoutMs,
      )
      strippedCredentials = this.options.persistCredentials === false && durable.credentials.length > 0
      this.state =
        this.options.persistCredentials === false ? { ...durable, credentials: [] } : structuredClone(durable)
      this.checkpoint = {
        state: structuredClone(this.state),
        manifest: structuredClone(durable),
        cache: cacheForState(this.cache, durable),
      }
      await garbageCollect(
        this.blobStore,
        durable,
        this.options.blobOperationTimeoutMs ?? blobOperationTimeoutMs,
      ).catch(() => {})
      if (durable.blobStore === "opfs")
        await probeBlobStore(this.blobStore, this.options.blobOperationTimeoutMs ?? blobOperationTimeoutMs)
    } else {
      this.blobStore = await this.blobStoreFactory.select()
      const migrated = migrateRuntimeState(
        saved,
        source,
        this.blobStore.backend,
        this.options.persistCredentials !== false,
      )
      await putReferencedBlobs(
        migrated.state,
        migrated.cache,
        this.blobStore,
        this.options.blobOperationTimeoutMs ?? blobOperationTimeoutMs,
      )
      const hydrated = await hydrateBlobCache(
        migrated.state,
        this.blobStore,
        this.options.blobOperationTimeoutMs ?? blobOperationTimeoutMs,
      )
      await this.put(stateKey, migrated.state)
      await garbageCollect(
        this.blobStore,
        migrated.state,
        this.options.blobOperationTimeoutMs ?? blobOperationTimeoutMs,
      ).catch(() => {})
      this.state = migrated.state
      this.cache = hydrated
      this.checkpoint = {
        state: structuredClone(this.state),
        manifest: structuredClone(this.state),
        cache: cacheForState(this.cache, this.state),
      }
    }

    this.key =
      this.options.persistCredentials === false
        ? undefined
        : await request<CryptoKey | undefined>(
            database.transaction(objectStoreName).objectStore(objectStoreName).get(vaultKey),
          )
    let changed = strippedCredentials || this.reconcileInterruptedMessages()
    const missingBaselines = this.state.sessions.filter(
      (session) => !this.state.sessionBaselines.some((item) => item.sessionID === session.id),
    )
    if (missingBaselines.length) {
      missingBaselines.forEach((session) => this.ensureSessionBaseline(session.id))
      changed = true
    }
    if (!this.key) {
      if (this.state.credentials.length) {
        this.prepareStateMutation()
        this.state.credentials = []
        this.mutated()
        changed = true
      }
      this.key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
      if (this.options.persistCredentials !== false) await this.put(vaultKey, this.key)
    }
    if (this.state.credentials.length && (await this.migrateLegacyCredentials())) changed = true
    if (changed) await this.save()
  }

  snapshot() {
    return structuredClone(this.state)
  }

  async save(signal?: AbortSignal) {
    const before = this.stateDraft
    this.stateDraft = undefined
    return this.enqueuePersistence(async () => {
      try {
        await this.persist(signal)
      } catch (error) {
        if (before) this.restoreState(before)
        throw error
      }
    })
  }

  commitStateMutation<T>(mutation: () => T, signal?: AbortSignal) {
    const pendingRollback = this.stateDraft
    this.stateDraft = undefined
    return this.enqueuePersistence(async () => {
      if (pendingRollback) {
        try {
          await this.persist(signal)
        } catch (error) {
          this.restoreState(pendingRollback)
          throw error
        }
      }
      assertNotAborted(signal)
      const before = structuredClone(this.state)
      try {
        this.stateTransaction = true
        const result = mutation()
        this.stateTransaction = false
        await this.persist(signal)
        return result
      } catch (error) {
        this.stateTransaction = false
        this.restoreState(before)
        throw error
      }
    })
  }

  commitWorkspaceMutation<T>(mutation: () => T, signal?: AbortSignal) {
    return this.commitStateMutation(mutation, signal)
  }

  async setCredential(providerID: string, key: string, metadata: CredentialMetadata, signal?: AbortSignal) {
    if (!this.key) throw new Error("Credential vault is not initialized")
    const encrypted = await this.encryptCredential(providerID, key, metadata)
    await this.commitStateMutation(() => this.upsertEncryptedCredential(encrypted), signal)
  }

  async connectCredential(
    providerID: string,
    key: string,
    metadata: CredentialMetadata,
    modelID: string,
    select: boolean,
    signal?: AbortSignal,
  ) {
    if (!this.key) throw new Error("Credential vault is not initialized")
    const encrypted = await this.encryptCredential(providerID, key, metadata)
    await this.commitStateMutation(() => {
      this.upsertEncryptedCredential(encrypted)
      this.setModelDefault(providerID, modelID, select)
    }, signal)
  }

  async credential(providerID: string) {
    if (!this.key) throw new Error("Credential vault is not initialized")
    const credential = this.state.credentials.find((item) => item.providerID === providerID)
    if (!credential) return
    const value = credentialPayload(await this.decryptCredential(credential))
    if (!value) throw new Error(`Stored credential is invalid: ${providerID}`)
    return { key: value.key, metadata: value.metadata }
  }

  connectedProviders() {
    return this.state.credentials.map((item) => item.providerID)
  }

  async removeCredential(providerID: string, signal?: AbortSignal) {
    await this.commitStateMutation(() => {
      this.prepareStateMutation()
      this.state.credentials = this.state.credentials.filter((item) => item.providerID !== providerID)
      if (this.state.selectedModel?.providerID === providerID) this.state.selectedModel = undefined
      this.mutated()
    }, signal)
  }

  async disconnectCredential(
    providerID: string,
    defaults: ModelPreference[],
    selectedModel: ModelPreference | undefined,
    signal?: AbortSignal,
  ) {
    const preferences = structuredClone(defaults)
    const selected = selectedModel ? { ...selectedModel } : undefined
    await this.commitStateMutation(() => {
      this.prepareStateMutation()
      this.state.credentials = this.state.credentials.filter((item) => item.providerID !== providerID)
      preferences.forEach((preference) => this.setModelDefault(preference.providerID, preference.modelID, false))
      this.selectModel(selected)
      this.mutated()
    }, signal)
  }

  modelDefault(providerID: string) {
    return this.state.modelDefaults.find((item) => item.providerID === providerID)?.modelID
  }

  setModelDefault(providerID: string, modelID: string, select = false) {
    this.prepareStateMutation()
    const preference = { providerID, modelID }
    const index = this.state.modelDefaults.findIndex((item) => item.providerID === providerID)
    if (index === -1) this.state.modelDefaults.push(preference)
    if (index !== -1) this.state.modelDefaults[index] = preference
    this.state.modelDefaults.sort((left, right) => left.providerID.localeCompare(right.providerID))
    if (select || !this.state.selectedModel) this.state.selectedModel = preference
    this.mutated()
  }

  selectedModel() {
    return this.state.selectedModel ? { ...this.state.selectedModel } : undefined
  }

  selectModel(preference?: ModelPreference) {
    this.prepareStateMutation()
    this.state.selectedModel = preference ? { ...preference } : undefined
    this.mutated()
  }

  workspaceFileInfos(): WorkspaceFileInfo[] {
    return this.state.files.map((file) => ({
      path: file.path,
      updated: file.updated,
      size: file.blob.size,
      binary: this.binary(file.path, file.blob),
    }))
  }

  workspaceFilePaths() {
    return this.state.files.map((file) => file.path)
  }

  workspaceFileInfo(filePath: string) {
    const path = normalizeWorkspacePath(filePath)
    const file = this.state.files.find((item) => item.path === path)
    if (!file) return
    return {
      path: file.path,
      updated: file.updated,
      size: file.blob.size,
      binary: this.binary(file.path, file.blob),
    } satisfies WorkspaceFileInfo
  }

  workspaceFiles(): WorkspaceFile[] {
    return this.state.files.map((file) => ({
      path: file.path,
      content: this.text(file.path, file.blob),
      updated: file.updated,
    }))
  }

  workspaceFile(filePath: string) {
    const path = normalizeWorkspacePath(filePath)
    const file = this.state.files.find((item) => item.path === path)
    if (!file) return
    return { path: file.path, content: this.text(file.path, file.blob), updated: file.updated }
  }

  workspaceFilesBytes(): WorkspaceByteFile[] {
    return this.state.files.map((file) => ({
      path: file.path,
      data: this.bytes(file.blob).slice(),
      updated: file.updated,
    }))
  }

  readWorkspaceFileBytes(filePath: string) {
    const path = normalizeWorkspacePath(filePath)
    const file = this.state.files.find((item) => item.path === path)
    return file ? this.bytes(file.blob).slice() : undefined
  }

  workspaceFilesBytesInfo(paths: readonly string[]) {
    const selected = new Set(paths)
    return this.state.files.filter((file) => selected.has(file.path)).map((file) => this.workspaceBytesInfo(file))
  }

  private workspaceBytesInfo(file: WorkspaceBlobFile) {
    const path = file.path
    const data = this.bytes(file.blob).slice()
    let binary = false
    try {
      decodeWorkspaceText(data, path)
    } catch (error) {
      if (!(error instanceof BinaryWorkspaceFileError)) throw error
      binary = true
    }
    return { path, data, binary }
  }

  writeWorkspaceFile(filePath: string, content: string) {
    const path = normalizeWorkspacePath(filePath)
    const bytes = encodeWorkspaceText(content, path)
    this.writeWorkspaceFileBytes(path, bytes)
    return this.workspaceFile(filePath)!
  }

  writeWorkspaceFileBytes(filePath: string, bytes: Uint8Array) {
    const path = normalizeWorkspacePath(filePath)
    if (!path) throw new Error("A file path is required")
    if (bytes.byteLength > maxFileBytes) throw new Error("Browser workspace files are limited to 2 MiB")
    const current = this.state.files.find((item) => item.path === path)
    const total = this.state.files.reduce(
      (size, file) => size + file.blob.size,
      bytes.byteLength - (current?.blob.size ?? 0),
    )
    if (total > maxWorkspaceBytes) throw new Error("The browser workspace is limited to 50 MiB")
    if (!current && this.state.files.length >= maxWorkspaceFiles)
      throw new Error("The browser workspace is limited to 10,000 files")
    this.prepareStateMutation()
    const file = { path, blob: this.cacheBlob(bytes), updated: Date.now() }
    const index = this.state.files.findIndex((item) => item.path === path)
    if (index === -1) this.state.files.push(file)
    if (index !== -1) this.state.files[index] = file
    this.state.files.sort((left, right) => left.path.localeCompare(right.path))
    this.mutated()
    return this.workspaceFileInfo(path)!
  }

  deleteWorkspaceFile(filePath: string) {
    const path = normalizeWorkspacePath(filePath)
    const found = this.state.files.some((file) => file.path === path)
    if (found) this.prepareStateMutation()
    this.state.files = this.state.files.filter((file) => file.path !== path)
    if (found) this.mutated()
    return found
  }

  replaceWorkspaceFiles(files: WorkspaceFile[]) {
    const values = files.map((file) => {
      const path = normalizeWorkspacePath(file.path)
      const data = encodeWorkspaceText(file.content, path)
      return { path, data, updated: file.updated }
    })
    this.replaceWorkspaceFilesBytes(values)
  }

  replaceWorkspaceFilesBytes(files: WorkspaceByteFile[]) {
    const normalized = new Map<string, WorkspaceByteFile>()
    files.forEach((file) => {
      const path = normalizeWorkspacePath(file.path)
      if (!path) return
      if (file.data.byteLength > maxFileBytes) throw new Error(`Workspace file exceeds the 2 MiB limit: ${path}`)
      if (!Number.isFinite(file.updated) || file.updated < 0)
        throw new Error(`Workspace file has an invalid timestamp: ${path}`)
      normalized.set(path, { path, data: file.data, updated: file.updated })
    })
    if (normalized.size > maxWorkspaceFiles) throw new Error("The browser workspace is limited to 10,000 files")
    if ([...normalized.values()].reduce((size, file) => size + file.data.byteLength, 0) > maxWorkspaceBytes)
      throw new Error("The browser workspace is limited to 50 MiB")
    this.prepareStateMutation()
    const values = [...normalized.values()].map(
      (file): WorkspaceBlobFile => ({ path: file.path, blob: this.cacheBlob(file.data), updated: file.updated }),
    )
    this.state.files = values.toSorted((left, right) => left.path.localeCompare(right.path))
    this.state.sessionBaselines.forEach((baseline) => (baseline.files = []))
    this.mutated()
  }

  ensureSessionBaseline(sessionID: string) {
    if (this.state.sessionBaselines.some((item) => item.sessionID === sessionID)) return
    this.prepareStateMutation()
    this.state.sessionBaselines.push({ sessionID, files: [] })
    this.mutated()
  }

  captureSessionFile(sessionID: string, filePath: string) {
    const path = normalizeWorkspacePath(filePath)
    const existing = this.state.sessionBaselines.find((item) => item.sessionID === sessionID)
    if (existing?.files.some((file) => file.path === path)) return
    this.prepareStateMutation()
    this.ensureSessionBaseline(sessionID)
    const baseline = this.state.sessionBaselines.find((item) => item.sessionID === sessionID)!
    const file = this.state.files.find((item) => item.path === path)
    baseline.files.push(file ? { path, blob: file.blob } : { path })
    baseline.files.sort((left, right) => left.path.localeCompare(right.path))
    this.mutated()
  }

  sessionDiff(sessionID: string): SnapshotFileDiff[] {
    const baseline = this.state.sessionBaselines.find((item) => item.sessionID === sessionID)?.files ?? []
    const before = new Map(baseline.map((file) => [file.path, file.blob]))
    const after = new Map(this.state.files.map((file) => [file.path, file.blob]))
    return [...before.keys()].toSorted().flatMap((file): SnapshotFileDiff[] => {
      const oldBlob = before.get(file)
      const newBlob = after.get(file)
      if (sameBlob(oldBlob, newBlob)) return []
      const status = oldBlob === undefined ? "added" : newBlob === undefined ? "deleted" : "modified"
      if ((oldBlob && this.binary(file, oldBlob)) || (newBlob && this.binary(file, newBlob)))
        return [{ file, additions: 0, deletions: 0, status }]
      const oldLines = oldBlob ? contentLines(this.text(file, oldBlob)) : []
      const newLines = newBlob ? contentLines(this.text(file, newBlob)) : []
      const prefix = commonPrefix(oldLines, newLines)
      const suffix = commonSuffix(oldLines, newLines, prefix)
      const removed = oldLines.slice(prefix, oldLines.length - suffix)
      const added = newLines.slice(prefix, newLines.length - suffix)
      return [
        {
          file,
          additions: added.length,
          deletions: removed.length,
          status,
          patch: [
            `--- ${oldBlob === undefined ? "/dev/null" : `a/${file}`}`,
            `+++ ${newBlob === undefined ? "/dev/null" : `b/${file}`}`,
            `@@ -${prefix + 1},${removed.length} +${prefix + 1},${added.length} @@`,
            ...removed.map((line) => `-${line}`),
            ...added.map((line) => `+${line}`),
          ].join("\n"),
        },
      ]
    })
  }

  messages(sessionID: string) {
    return structuredClone(this.state.messages.filter((item) => item.info.sessionID === sessionID))
  }

  upsertSession(session: Session) {
    const value = structuredClone(session)
    this.prepareStateMutation()
    const index = this.state.sessions.findIndex((item) => item.id === session.id)
    if (index === -1) this.state.sessions.push(value)
    if (index !== -1) this.state.sessions[index] = value
    this.mutated()
  }

  deleteSession(sessionID: string) {
    this.prepareStateMutation()
    this.state.sessions = this.state.sessions.filter((item) => item.id !== sessionID)
    this.state.messages = this.state.messages.filter((item) => item.info.sessionID !== sessionID)
    this.state.sessionBaselines = this.state.sessionBaselines.filter((item) => item.sessionID !== sessionID)
    this.mutated()
  }

  upsertMessage(message: StoredMessage) {
    const value = structuredClone(message)
    this.prepareStateMutation()
    const index = this.state.messages.findIndex((item) => item.info.id === message.info.id)
    if (index === -1) this.state.messages.push(value)
    if (index !== -1) this.state.messages[index] = value
    this.mutated()
  }

  completeAssistant(messageID: string, info: AssistantMessage, parts: Part[]) {
    const value = structuredClone({ info, parts })
    this.prepareStateMutation()
    const message = this.state.messages.find((item) => item.info.id === messageID)
    if (!message) this.state.messages.push(value)
    if (message) {
      message.info = value.info
      message.parts = value.parts
    }
    this.mutated()
  }

  close() {
    void this.database.then((database) => database.close())
  }

  private enqueuePersistence<T>(operation: () => Promise<T>) {
    this.queuedSaves += 1
    const queued = this.saving.then(operation)
    const settled = queued.then(
      (value) => {
        this.queuedSaves -= 1
        return value
      },
      (error: unknown) => {
        this.queuedSaves -= 1
        throw error
      },
    )
    this.saving = settled.then(
      () => {},
      () => {},
    )
    return settled
  }

  private async persist(signal?: AbortSignal) {
    if (!this.blobStore) throw new Error("Workspace blob storage is not initialized")
    const state = structuredClone(this.state)
    const manifest = this.persistedState(state)
    const cache = new Map(this.cache)
    const checkpointCache = cacheForState(cache, manifest)
    assertNotAborted(signal)
    await putReferencedBlobs(
      manifest,
      cache,
      this.blobStore,
      this.options.blobOperationTimeoutMs ?? blobOperationTimeoutMs,
      referencedHashes(this.checkpoint.manifest),
      signal,
    )
    await this.put(stateKey, manifest, signal)
    this.checkpoint = {
      state,
      manifest,
      cache: checkpointCache,
    }
    await garbageCollect(
      this.blobStore,
      manifest,
      this.options.blobOperationTimeoutMs ?? blobOperationTimeoutMs,
    ).catch(() => {})
    this.pruneLiveCache()
  }

  private prepareStateMutation() {
    if (this.stateTransaction) return
    if (this.queuedSaves) throw new Error("Runtime state persistence is in progress; retry the mutation")
    if (!this.stateDraft) this.stateDraft = structuredClone(this.state)
  }

  private restoreState(state: RuntimeState) {
    this.state = structuredClone(state)
    this.stateDraft = undefined
    this.revision += 1
    this.pruneLiveCache()
  }

  private pruneLiveCache() {
    const refs = [...referencedBlobs(this.state), ...referencedBlobs(this.checkpoint.state)]
    const cache = new Map<string, Uint8Array>()
    refs.forEach((ref) => {
      if (cache.has(ref.sha256)) return
      const bytes = this.cache.get(ref.sha256) ?? this.checkpoint.cache.get(ref.sha256)
      if (bytes) cache.set(ref.sha256, bytes)
    })
    this.cache = cache
  }

  private reconcileInterruptedMessages() {
    const interrupted = this.state.messages.filter(
      (message): message is StoredMessage & { info: AssistantMessage } =>
        message.info.role === "assistant" && !message.info.time.completed,
    )
    if (!interrupted.length) return false
    this.prepareStateMutation()
    interrupted.forEach((message) => {
      const completed = Date.now()
      message.info.time.completed = completed
      message.info.finish = "error"
      message.info.error = { name: "MessageAbortedError", data: { message: "The browser session was interrupted" } }
      message.parts.forEach((part) => {
        if (part.type !== "tool" || (part.state.status !== "pending" && part.state.status !== "running")) return
        const start = part.state.status === "running" ? part.state.time.start : message.info.time.created
        part.state = {
          status: "error",
          input: part.state.input,
          error: "The browser session was interrupted before the tool completed",
          time: { start, end: completed },
        }
      })
    })
    this.mutated()
    return true
  }

  private persistedState(state = this.state): RuntimeState {
    if (this.options.persistCredentials !== false) return state
    return { ...state, credentials: [] }
  }

  private async migrateLegacyCredentials() {
    const migrations = await Promise.all(
      this.state.credentials.map(async (encrypted) => {
        const value = await this.decryptCredential(encrypted).catch(() => undefined)
        const payload = credentialPayload(value)
        if (!payload?.legacyModel) return
        const credential = await this.encryptCredential(encrypted.providerID, payload.key, payload.metadata).catch(
          () => undefined,
        )
        if (!credential) return
        return { credential, modelID: payload.legacyModel }
      }),
    )
    const valid = migrations
      .filter((item) => item !== undefined)
      .toSorted((left, right) => left.credential.providerID.localeCompare(right.credential.providerID))
    if (valid.length) this.prepareStateMutation()
    valid.forEach((migration) => {
      const index = this.state.credentials.findIndex(
        (credential) => credential.providerID === migration.credential.providerID,
      )
      if (index !== -1) this.state.credentials[index] = migration.credential
      if (!this.modelDefault(migration.credential.providerID))
        this.setModelDefault(migration.credential.providerID, migration.modelID)
    })
    if (valid.length) this.mutated()
    return valid.length > 0
  }

  private upsertEncryptedCredential(credential: EncryptedCredential) {
    this.prepareStateMutation()
    const index = this.state.credentials.findIndex((item) => item.providerID === credential.providerID)
    if (index === -1) this.state.credentials.push(credential)
    if (index !== -1) this.state.credentials[index] = credential
    this.mutated()
  }

  private async encryptCredential(providerID: string, key: string, metadata: CredentialMetadata) {
    if (!this.key) throw new Error("Credential vault is not initialized")
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: new TextEncoder().encode(`opencode-browser-credential:${providerID}:v1`),
      },
      this.key,
      new TextEncoder().encode(JSON.stringify({ key, metadata })),
    )
    return { providerID, iv: [...iv], data: [...new Uint8Array(data)] }
  }

  private async decryptCredential(credential: EncryptedCredential) {
    if (!this.key) throw new Error("Credential vault is not initialized")
    const data = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: new Uint8Array(credential.iv),
        additionalData: new TextEncoder().encode(`opencode-browser-credential:${credential.providerID}:v1`),
      },
      this.key,
      new Uint8Array(credential.data),
    )
    return parse(new TextDecoder().decode(data))
  }

  private cacheBlob(bytes: Uint8Array) {
    const copy = bytes.slice()
    const ref = createBlobRef(copy)
    const existing = this.cache.get(ref.sha256)
    if (existing && !equalBytes(existing, copy)) throw new Error(`Workspace SHA-256 collision: ${ref.sha256}`)
    if (!existing) this.cache.set(ref.sha256, copy)
    return ref
  }

  private bytes(ref: BlobRef) {
    const bytes = this.cache.get(ref.sha256)
    if (!bytes) throw new Error(`Workspace blob is not hydrated: ${ref.sha256}`)
    verifyBlob(ref, bytes)
    return bytes
  }

  private text(filePath: string, ref: BlobRef) {
    return decodeWorkspaceText(this.bytes(ref), filePath)
  }

  private binary(filePath: string, ref: BlobRef) {
    try {
      this.text(filePath, ref)
      return false
    } catch (error) {
      if (error instanceof BinaryWorkspaceFileError) return true
      throw error
    }
  }

  private mutated() {
    this.revision += 1
  }

  private async put(key: string, value: unknown, signal?: AbortSignal) {
    assertNotAborted(signal)
    const database = await this.database
    assertNotAborted(signal)
    const transaction = database.transaction(objectStoreName, "readwrite", { durability: "strict" })
    let timedOut = false
    const completion = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"))
      transaction.onabort = () =>
        reject(
          transaction.error ??
            new Error(
              timedOut
                ? `IndexedDB transaction timed out after ${this.options.transactionTimeoutMs ?? transactionTimeoutMs}ms`
                : "IndexedDB transaction was aborted",
            ),
        )
    })
    const abort = () => {
      try {
        transaction.abort()
      } catch {}
    }
    const timeout = setTimeout(() => {
      timedOut = true
      abort()
    }, this.options.transactionTimeoutMs ?? transactionTimeoutMs)
    signal?.addEventListener("abort", abort, { once: true })
    try {
      await Promise.all([request(transaction.objectStore(objectStoreName).put(value, key)), completion])
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener("abort", abort)
    }
  }
}

function initialState(blobStore: BlobStoreBackend): RuntimeState {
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

function runtimeStateSource(value: unknown): "fresh" | "legacy" | "v2" | "v3" {
  if (value === undefined) return "fresh"
  const input = record(value)
  if (!input) throw new Error("Browser runtime state is corrupt or has an unknown format")
  if (!("version" in input)) {
    if (
      Array.isArray(input.sessions) &&
      Array.isArray(input.messages) &&
      Array.isArray(input.credentials) &&
      Array.isArray(input.files)
    )
      return "legacy"
    throw new Error("Browser runtime state is corrupt or has an unknown legacy format")
  }
  if (input.version === 2) return "v2"
  if (input.version === 3) return "v3"
  throw new Error(`Unsupported browser runtime state version: ${String(input.version)}`)
}

function runtimeStateV3(value: unknown): RuntimeState {
  const input = requireRecord(value, "Browser runtime state v3 is invalid")
  if (input.version !== 3) throw new Error("Browser runtime state v3 has an invalid version")
  if (input.blobStore !== "opfs" && input.blobStore !== "indexeddb")
    throw new Error("Browser runtime state v3 has an invalid blobStore backend")
  const common = runtimeCommon(input, "v3", true)
  const files = requireArray(input.files, "Browser runtime state v3 files are invalid").map((value) => {
    const file = requireRecord(value, "Browser runtime state v3 contains an invalid workspace file")
    return {
      path: requireStoredPath(file.path),
      blob: requireBlobRef(file.blob),
      updated: requireTimestamp(file.updated),
    }
  })
  requireUnique(
    files.map((file) => file.path),
    "Browser runtime state v3 contains duplicate workspace paths",
  )
  if (files.length > maxWorkspaceFiles) throw new Error("Browser runtime state exceeds the workspace file limit")
  if (files.reduce((total, file) => total + file.blob.size, 0) > maxWorkspaceBytes)
    throw new Error("Browser runtime state exceeds the workspace byte limit")
  const sessionBaselines = requireArray(input.sessionBaselines, "Browser runtime state v3 baselines are invalid").map(
    (value) => {
      const baseline = requireRecord(value, "Browser runtime state v3 contains an invalid session baseline")
      if (typeof baseline.sessionID !== "string" || !baseline.sessionID)
        throw new Error("Browser runtime state v3 contains an invalid baseline session ID")
      const baselineFiles = requireArray(
        baseline.files,
        "Browser runtime state v3 contains invalid baseline files",
      ).map((value) => {
        const file = requireRecord(value, "Browser runtime state v3 contains an invalid baseline file")
        const path = requireStoredPath(file.path)
        if (!("blob" in file) || file.blob === undefined) return { path }
        return { path, blob: requireBlobRef(file.blob) }
      })
      requireUnique(
        baselineFiles.map((file) => file.path),
        "Browser runtime state v3 contains duplicate baseline paths",
      )
      return { sessionID: baseline.sessionID, files: baselineFiles }
    },
  )
  requireUnique(
    sessionBaselines.map((baseline) => baseline.sessionID),
    "Browser runtime state v3 contains duplicate session baselines",
  )
  return { version: 3, blobStore: input.blobStore, ...common, files, sessionBaselines }
}

function migrateRuntimeState(
  value: unknown,
  source: "fresh" | "legacy" | "v2",
  blobStore: BlobStoreBackend,
  persistCredentials: boolean,
) {
  if (source === "fresh") return { state: initialState(blobStore), cache: new Map<string, Uint8Array>() }
  const input = requireRecord(value, `Browser runtime ${source} state is invalid`)
  const common = runtimeCommon(input, source, source === "v2")
  const cache = new Map<string, Uint8Array>()
  const files = requireArray(input.files, `Browser runtime ${source} workspace files are invalid`).map((value) => {
    const file = requireRecord(value, `Browser runtime ${source} contains an invalid workspace file`)
    if (typeof file.content !== "string")
      throw new Error(`Browser runtime ${source} workspace file content must be text`)
    const path = requireMigratedPath(file.path)
    const bytes = encodeWorkspaceUtf8(file.content, path)
    const blob = addCachedBlob(cache, bytes)
    if (blob.size > maxFileBytes) throw new Error(`Browser runtime ${source} contains an oversized workspace file`)
    return { path, blob, updated: requireTimestamp(file.updated) }
  })
  requireUnique(
    files.map((file) => file.path),
    `Browser runtime ${source} contains duplicate workspace paths`,
  )
  if (files.length > maxWorkspaceFiles) throw new Error(`Browser runtime ${source} exceeds the workspace file limit`)
  if (files.reduce((total, file) => total + file.blob.size, 0) > maxWorkspaceBytes)
    throw new Error(`Browser runtime ${source} exceeds the workspace byte limit`)
  const sessionBaselines =
    source === "legacy"
      ? []
      : requireArray(input.sessionBaselines, "Browser runtime v2 baselines are invalid").map((value) => {
          const baseline = requireRecord(value, "Browser runtime v2 contains an invalid session baseline")
          if (typeof baseline.sessionID !== "string" || !baseline.sessionID)
            throw new Error("Browser runtime v2 contains an invalid baseline session ID")
          const baselineFiles = requireArray(baseline.files, "Browser runtime v2 contains invalid baseline files").map(
            (value) => {
              const file = requireRecord(value, "Browser runtime v2 contains an invalid baseline file")
              const path = requireMigratedPath(file.path)
              if (file.content === undefined) return { path }
              if (typeof file.content !== "string")
                throw new Error("Browser runtime v2 baseline file content must be text or absent")
              const blob = addCachedBlob(cache, encodeWorkspaceUtf8(file.content, path))
              if (blob.size > maxFileBytes) throw new Error("Browser runtime v2 contains an oversized baseline file")
              return { path, blob }
            },
          )
          requireUnique(
            baselineFiles.map((file) => file.path),
            "Browser runtime v2 contains duplicate baseline paths",
          )
          return { sessionID: baseline.sessionID, files: baselineFiles }
        })
  requireUnique(
    sessionBaselines.map((baseline) => baseline.sessionID),
    `Browser runtime ${source} contains duplicate session baselines`,
  )
  return {
    state: {
      version: 3,
      blobStore,
      ...common,
      credentials: persistCredentials ? common.credentials : [],
      files,
      sessionBaselines,
    } satisfies RuntimeState,
    cache,
  }
}

function runtimeCommon(input: Record<string, unknown>, source: string, strict: boolean) {
  const sessions = requireArray(input.sessions, `Browser runtime ${source} sessions are invalid`) as Session[]
  const messages = requireArray(input.messages, `Browser runtime ${source} messages are invalid`) as StoredMessage[]
  const credentials = requireArray(input.credentials, `Browser runtime ${source} credentials are invalid`).map(
    requireEncryptedCredential,
  )
  const defaults = input.modelDefaults
  if (strict && !Array.isArray(defaults)) throw new Error(`Browser runtime ${source} model defaults are invalid`)
  const modelDefaults = modelPreferences(defaults)
  if (strict && modelDefaults.length !== (defaults as unknown[]).length)
    throw new Error(`Browser runtime ${source} contains an invalid model preference`)
  const selectedModel = modelPreference(input.selectedModel)
  if (strict && input.selectedModel !== undefined && !selectedModel)
    throw new Error(`Browser runtime ${source} selected model is invalid`)
  return { sessions, messages, credentials, modelDefaults, selectedModel }
}

async function hydrateBlobCache(state: RuntimeState, store: BlobStore, timeoutMs: number) {
  const cache = new Map<string, Uint8Array>()
  for (const ref of referencedBlobs(state)) {
    if (cache.has(ref.sha256)) continue
    const bytes = await blobOperation(store, "get", timeoutMs, (signal) => store.get(ref, signal))
    verifyBlob(ref, bytes)
    cache.set(ref.sha256, bytes.slice())
  }
  return cache
}

async function putReferencedBlobs(
  state: RuntimeState,
  cache: ReadonlyMap<string, Uint8Array>,
  store: BlobStore,
  timeoutMs: number,
  durable = new Set<string>(),
  signal?: AbortSignal,
) {
  for (const ref of referencedBlobs(state)) {
    if (durable.has(ref.sha256)) continue
    const bytes = cache.get(ref.sha256)
    if (!bytes) throw new Error(`Workspace blob is not available for persistence: ${ref.sha256}`)
    verifyBlob(ref, bytes)
    assertNotAborted(signal)
    await blobOperation(store, "put", timeoutMs, (operationSignal) => store.put(ref, bytes, operationSignal), signal)
    durable.add(ref.sha256)
  }
  assertNotAborted(signal)
}

async function garbageCollect(store: BlobStore, state: RuntimeState, timeoutMs: number) {
  const retained = referencedHashes(state)
  const keys = await blobOperation(store, "keys", timeoutMs, (signal) => store.keys(signal))
  for (const hash of keys)
    if (!retained.has(hash))
      await blobOperation(store, "delete", timeoutMs, (signal) => store.delete(hash, signal))
}

async function blobOperation<T>(
  store: BlobStore,
  name: "get" | "put" | "keys" | "delete",
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
) {
  assertNotAborted(signal)
  const controller = new AbortController()
  let interruption: Error | undefined
  let interrupt = () => {}
  const interrupted = new Promise<void>((resolve) => {
    interrupt = resolve
  })
  const abort = () => {
    if (interruption) return
    interruption = new DOMException("The operation was aborted", "AbortError")
    controller.abort()
    interrupt()
  }
  const timeout = setTimeout(() => {
    if (interruption) return
    interruption = new Error(`Workspace blob ${store.backend} ${name} timed out after ${timeoutMs}ms`)
    controller.abort()
    interrupt()
  }, timeoutMs)
  signal?.addEventListener("abort", abort, { once: true })
  if (signal?.aborted) abort()
  const operation = run(controller.signal).then(
    (value) => ({ status: "complete" as const, value }),
    (error: unknown) => ({ status: "error" as const, error }),
  )
  try {
    const outcome = await Promise.race([
      operation,
      interrupted.then(() => ({ status: "interrupted" as const })),
    ])
    if (outcome.status === "complete" && !interruption) return outcome.value
    if (outcome.status === "error" && !interruption) throw outcome.error
    let cleanup: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      operation,
      new Promise<void>((resolve) => {
        cleanup = setTimeout(resolve, blobAbortCleanupMs)
      }),
    ])
    if (cleanup) clearTimeout(cleanup)
    throw interruption ?? new Error(`Workspace blob ${store.backend} ${name} was interrupted`)
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener("abort", abort)
  }
}

function cacheForState(cache: ReadonlyMap<string, Uint8Array>, state: RuntimeState) {
  return new Map(
    referencedBlobs(state).map((ref) => {
      const bytes = cache.get(ref.sha256)
      if (!bytes) throw new Error(`Workspace checkpoint blob is missing: ${ref.sha256}`)
      return [ref.sha256, bytes] as const
    }),
  )
}

function referencedBlobs(state: RuntimeState) {
  const seen = new Set<string>()
  const values = [
    ...state.files.map((file) => file.blob),
    ...state.sessionBaselines.flatMap((baseline) => baseline.files.flatMap((file) => (file.blob ? [file.blob] : []))),
  ]
  return values.filter((ref) => {
    if (seen.has(ref.sha256)) return false
    seen.add(ref.sha256)
    return true
  })
}

function referencedHashes(state: RuntimeState) {
  return new Set(referencedBlobs(state).map((ref) => ref.sha256))
}

function addCachedBlob(cache: Map<string, Uint8Array>, bytes: Uint8Array) {
  const copy = bytes.slice()
  const ref = createBlobRef(copy)
  const existing = cache.get(ref.sha256)
  if (existing && !equalBytes(existing, copy)) throw new Error(`Workspace SHA-256 collision: ${ref.sha256}`)
  if (!existing) cache.set(ref.sha256, copy)
  return ref
}

function requireBlobRef(value: unknown): BlobRef {
  const ref = requireRecord(value, "Browser runtime state contains an invalid blob reference")
  if (typeof ref.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(ref.sha256))
    throw new Error("Browser runtime state contains an invalid blob SHA-256")
  if (!Number.isSafeInteger(ref.size) || Number(ref.size) < 0 || Number(ref.size) > maxFileBytes)
    throw new Error("Browser runtime state contains an invalid blob size")
  return { sha256: ref.sha256, size: Number(ref.size) }
}

function requireEncryptedCredential(value: unknown): EncryptedCredential {
  const credential = requireRecord(value, "Browser runtime state contains an invalid credential")
  if (typeof credential.providerID !== "string" || !credential.providerID)
    throw new Error("Browser runtime state contains an invalid credential provider")
  if (!byteArray(credential.iv) || !byteArray(credential.data))
    throw new Error("Browser runtime state contains invalid encrypted credential bytes")
  return { providerID: credential.providerID, iv: credential.iv, data: credential.data }
}

function byteArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
}

function requireStoredPath(value: unknown) {
  if (typeof value !== "string" || !value) throw new Error("Browser runtime state contains an invalid workspace path")
  const path = normalizeWorkspacePath(value)
  if (path !== value) throw new Error(`Browser runtime state contains a non-canonical workspace path: ${value}`)
  return path
}

function requireMigratedPath(value: unknown) {
  if (typeof value !== "string") throw new Error("Browser runtime state contains an invalid workspace path")
  const path = normalizeWorkspacePath(value)
  if (!path) throw new Error("Browser runtime state contains an empty workspace path")
  return path
}

function requireTimestamp(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    throw new Error("Browser runtime state contains an invalid workspace timestamp")
  return value
}

function requireUnique(values: string[], message: string) {
  if (new Set(values).size !== values.length) throw new Error(message)
}

function requireArray(value: unknown, message: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(message)
  return value
}

function requireRecord(value: unknown, message: string) {
  const input = record(value)
  if (!input) throw new Error(message)
  return input
}

function assertNotAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("The operation was aborted", "AbortError")
}

function credentialPayload(value: unknown) {
  const input = record(value)
  const metadata = record(input?.metadata)
  if (typeof input?.key !== "string") return
  const endpoint = typeof metadata?.endpoint === "string" ? metadata.endpoint : undefined
  const model = typeof metadata?.model === "string" ? metadata.model.trim() : ""
  return {
    key: input.key,
    metadata: endpoint ? { endpoint } : {},
    legacyModel: model || undefined,
  }
}

function modelPreferences(value: unknown) {
  if (!Array.isArray(value)) return []
  return value
    .map(modelPreference)
    .filter((item) => item !== undefined)
    .filter((item, index, all) => all.findIndex((other) => other.providerID === item.providerID) === index)
    .toSorted((left, right) => left.providerID.localeCompare(right.providerID))
}

function modelPreference(value: unknown): ModelPreference | undefined {
  const input = record(value)
  if (typeof input?.providerID !== "string" || !input.providerID) return
  if (typeof input.modelID !== "string" || !input.modelID) return
  return { providerID: input.providerID, modelID: input.modelID }
}

function parse(value: string) {
  try {
    return JSON.parse(value) as unknown
  } catch {
    return
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return
  return value as Record<string, unknown>
}

function sameBlob(left: BlobRef | undefined, right: BlobRef | undefined) {
  if (!left || !right) return left === right
  return left.sha256 === right.sha256 && left.size === right.size
}

function equalBytes(left: Uint8Array, right: Uint8Array) {
  if (left.byteLength !== right.byteLength) return false
  return left.every((byte, index) => byte === right[index])
}

function commonPrefix(left: string[], right: string[]) {
  const length = Math.min(left.length, right.length)
  let index = 0
  while (index < length && left[index] === right[index]) index += 1
  return index
}

function contentLines(content: string) {
  return content === "" ? [] : content.split("\n")
}

function commonSuffix(left: string[], right: string[], prefix: number) {
  const length = Math.min(left.length, right.length) - prefix
  let index = 0
  while (index < length && left[left.length - 1 - index] === right[right.length - 1 - index]) index += 1
  return index
}
