import type { AssistantMessage, Message, Part, Session, SnapshotFileDiff } from "@opencode-ai/sdk/v2/client"
import { normalizeWorkspacePath, type WorkspaceFile } from "./workspace"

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

type SessionBaselineFile = {
  path: string
  content?: string
}

export type RuntimeState = {
  version: 2
  sessions: Session[]
  messages: StoredMessage[]
  credentials: EncryptedCredential[]
  modelDefaults: ModelPreference[]
  selectedModel?: ModelPreference
  files: WorkspaceFile[]
  sessionBaselines: { sessionID: string; files: SessionBaselineFile[] }[]
}

const initialState: RuntimeState = {
  version: 2,
  sessions: [],
  messages: [],
  credentials: [],
  modelDefaults: [],
  files: [],
  sessionBaselines: [],
}

const databaseName = "opencode-browser-runtime"
const objectStoreName = "runtime"
const stateKey = "state"
const vaultKey = "vault-key"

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
  private state: RuntimeState = structuredClone(initialState)
  private checkpoint: RuntimeState = structuredClone(initialState)
  private key: CryptoKey | undefined

  constructor(private options: { persistCredentials?: boolean; database?: Promise<IDBDatabase> } = {}) {
    this.database = options.database ?? openDatabase()
  }

  async initialize() {
    const database = await this.database
    const saved = await request<Partial<RuntimeState> | undefined>(
      database.transaction(objectStoreName).objectStore(objectStoreName).get(stateKey),
    )
    this.state = {
      version: 2,
      sessions: Array.isArray(saved?.sessions) ? saved.sessions : [],
      messages: Array.isArray(saved?.messages) ? saved.messages : [],
      credentials:
        this.options.persistCredentials === false ? [] : Array.isArray(saved?.credentials) ? saved.credentials : [],
      modelDefaults: modelPreferences(saved?.modelDefaults),
      selectedModel: modelPreference(saved?.selectedModel),
      files: Array.isArray(saved?.files) ? saved.files : [],
      sessionBaselines: saved?.version === 2 && Array.isArray(saved.sessionBaselines) ? saved.sessionBaselines : [],
    }
    this.key =
      this.options.persistCredentials === false
        ? undefined
        : await request<CryptoKey | undefined>(
            database.transaction(objectStoreName).objectStore(objectStoreName).get(vaultKey),
          )
    let changed = this.reconcileInterruptedMessages()
    if (saved?.version !== 2) changed = true
    const missingBaselines = this.state.sessions.filter(
      (session) => !this.state.sessionBaselines.some((item) => item.sessionID === session.id),
    )
    if (missingBaselines.length) {
      missingBaselines.forEach((session) => this.ensureSessionBaseline(session.id))
      changed = true
    }
    if (!this.key) {
      if (this.state.credentials.length) {
        this.state.credentials = []
        changed = true
      }
      this.key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
      if (this.options.persistCredentials !== false) await this.put(vaultKey, this.key)
    }
    if (this.state.credentials.length && (await this.migrateLegacyCredentials())) changed = true
    if (changed) await this.put(stateKey, this.persistedState())
    this.checkpoint = structuredClone(this.state)
  }

  snapshot() {
    return this.state
  }

  async save() {
    try {
      await this.put(stateKey, this.persistedState())
      this.checkpoint = structuredClone(this.state)
    } catch (error) {
      this.state = structuredClone(this.checkpoint)
      throw error
    }
  }

  async setCredential(providerID: string, key: string, metadata: CredentialMetadata) {
    if (!this.key) throw new Error("Credential vault is not initialized")
    const encrypted = await this.encryptCredential(providerID, key, metadata)
    const index = this.state.credentials.findIndex((item) => item.providerID === providerID)
    if (index === -1) this.state.credentials.push(encrypted)
    if (index !== -1) this.state.credentials[index] = encrypted
    await this.save()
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

  async removeCredential(providerID: string) {
    this.state.credentials = this.state.credentials.filter((item) => item.providerID !== providerID)
    if (this.state.selectedModel?.providerID === providerID) this.state.selectedModel = undefined
    await this.save()
  }

  modelDefault(providerID: string) {
    return this.state.modelDefaults.find((item) => item.providerID === providerID)?.modelID
  }

  setModelDefault(providerID: string, modelID: string, select = false) {
    const preference = { providerID, modelID }
    const index = this.state.modelDefaults.findIndex((item) => item.providerID === providerID)
    if (index === -1) this.state.modelDefaults.push(preference)
    if (index !== -1) this.state.modelDefaults[index] = preference
    this.state.modelDefaults.sort((left, right) => left.providerID.localeCompare(right.providerID))
    if (select || !this.state.selectedModel) this.state.selectedModel = preference
  }

  selectedModel() {
    return this.state.selectedModel
  }

  selectModel(preference?: ModelPreference) {
    this.state.selectedModel = preference
  }

  workspaceFiles() {
    return this.state.files
  }

  workspaceFile(filePath: string) {
    const path = normalizeWorkspacePath(filePath)
    return this.state.files.find((file) => file.path === path)
  }

  writeWorkspaceFile(filePath: string, content: string) {
    const path = normalizeWorkspacePath(filePath)
    if (!path) throw new Error("A file path is required")
    const file = { path, content, updated: Date.now() }
    const index = this.state.files.findIndex((item) => item.path === path)
    if (index === -1) this.state.files.push(file)
    if (index !== -1) this.state.files[index] = file
    this.state.files.sort((left, right) => left.path.localeCompare(right.path))
    return file
  }

  deleteWorkspaceFile(filePath: string) {
    const path = normalizeWorkspacePath(filePath)
    const found = this.state.files.some((file) => file.path === path)
    this.state.files = this.state.files.filter((file) => file.path !== path)
    return found
  }

  replaceWorkspaceFiles(files: WorkspaceFile[]) {
    this.state.files = files
      .map((file) => ({ ...file, path: normalizeWorkspacePath(file.path) }))
      .filter((file) => file.path)
      .toSorted((left, right) => left.path.localeCompare(right.path))
    this.state.sessionBaselines.forEach((baseline) => (baseline.files = []))
  }

  ensureSessionBaseline(sessionID: string) {
    if (this.state.sessionBaselines.some((item) => item.sessionID === sessionID)) return
    this.state.sessionBaselines.push({ sessionID, files: [] })
  }

  captureSessionFile(sessionID: string, filePath: string) {
    this.ensureSessionBaseline(sessionID)
    const baseline = this.state.sessionBaselines.find((item) => item.sessionID === sessionID)!
    const path = normalizeWorkspacePath(filePath)
    if (baseline.files.some((file) => file.path === path)) return
    baseline.files.push({ path, content: this.workspaceFile(path)?.content })
    baseline.files.sort((left, right) => left.path.localeCompare(right.path))
  }

  sessionDiff(sessionID: string): SnapshotFileDiff[] {
    const baseline = this.state.sessionBaselines.find((item) => item.sessionID === sessionID)?.files ?? []
    const before = new Map(baseline.map((file) => [file.path, file.content]))
    const after = new Map(this.state.files.map((file) => [file.path, file.content]))
    return [...before.keys()].toSorted().flatMap((file): SnapshotFileDiff[] => {
      const oldContent = before.get(file)
      const newContent = after.get(file)
      if (oldContent === newContent) return []
      const oldLines = oldContent?.split("\n") ?? []
      const newLines = newContent?.split("\n") ?? []
      const prefix = commonPrefix(oldLines, newLines)
      const suffix = commonSuffix(oldLines, newLines, prefix)
      const removed = oldLines.slice(prefix, oldLines.length - suffix)
      const added = newLines.slice(prefix, newLines.length - suffix)
      return [
        {
          file,
          additions: added.length,
          deletions: removed.length,
          status: oldContent === undefined ? "added" : newContent === undefined ? "deleted" : "modified",
          patch: [
            `--- ${oldContent === undefined ? "/dev/null" : `a/${file}`}`,
            `+++ ${newContent === undefined ? "/dev/null" : `b/${file}`}`,
            `@@ -${prefix + 1},${removed.length} +${prefix + 1},${added.length} @@`,
            ...removed.map((line) => `-${line}`),
            ...added.map((line) => `+${line}`),
          ].join("\n"),
        },
      ]
    })
  }

  messages(sessionID: string) {
    return this.state.messages.filter((item) => item.info.sessionID === sessionID)
  }

  upsertSession(session: Session) {
    const index = this.state.sessions.findIndex((item) => item.id === session.id)
    if (index === -1) this.state.sessions.push(session)
    if (index !== -1) this.state.sessions[index] = session
  }

  deleteSession(sessionID: string) {
    this.state.sessions = this.state.sessions.filter((item) => item.id !== sessionID)
    this.state.messages = this.state.messages.filter((item) => item.info.sessionID !== sessionID)
    this.state.sessionBaselines = this.state.sessionBaselines.filter((item) => item.sessionID !== sessionID)
  }

  upsertMessage(message: StoredMessage) {
    const index = this.state.messages.findIndex((item) => item.info.id === message.info.id)
    if (index === -1) this.state.messages.push(message)
    if (index !== -1) this.state.messages[index] = message
  }

  completeAssistant(messageID: string, info: AssistantMessage, parts: Part[]) {
    const message = this.state.messages.find((item) => item.info.id === messageID)
    if (!message) this.state.messages.push({ info, parts })
    if (message) {
      message.info = info
      message.parts = parts
    }
  }

  close() {
    void this.database.then((database) => database.close())
  }

  private reconcileInterruptedMessages() {
    let changed = false
    this.state.messages.forEach((message) => {
      if (message.info.role !== "assistant" || message.info.time.completed) return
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
      changed = true
    })
    return changed
  }

  private persistedState(): RuntimeState {
    if (this.options.persistCredentials !== false) return this.state
    return { ...this.state, credentials: [] }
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
    valid.forEach((migration) => {
      const index = this.state.credentials.findIndex(
        (credential) => credential.providerID === migration.credential.providerID,
      )
      if (index !== -1) this.state.credentials[index] = migration.credential
      if (!this.modelDefault(migration.credential.providerID))
        this.setModelDefault(migration.credential.providerID, migration.modelID)
    })
    return valid.length > 0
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

  private async put(key: string, value: unknown) {
    const database = await this.database
    const transaction = database.transaction(objectStoreName, "readwrite", { durability: "strict" })
    const completion = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"))
      transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction was aborted"))
    })
    await request(transaction.objectStore(objectStoreName).put(value, key))
    await completion
  }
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

function commonPrefix(left: string[], right: string[]) {
  const length = Math.min(left.length, right.length)
  let index = 0
  while (index < length && left[index] === right[index]) index += 1
  return index
}

function commonSuffix(left: string[], right: string[], prefix: number) {
  const length = Math.min(left.length, right.length) - prefix
  let index = 0
  while (index < length && left[left.length - 1 - index] === right[right.length - 1 - index]) index += 1
  return index
}
