/// <reference lib="webworker" />

import type {
  AssistantMessage,
  FilePart,
  GlobalEvent,
  Part,
  ReasoningPart,
  Session,
  TextPart,
  ToolPart,
  UserMessage,
} from "@opencode-ai/sdk/v2/client"
import {
  BrowserCatalog,
  browserProviderIDs,
  isBrowserProviderID,
  providerAuthMethods,
  type BrowserProviderID,
  type CustomCatalogModel,
} from "./catalog"
import {
  ProviderHTTPError,
  ProviderTransportError,
  streamProvider,
  validateCustomEndpoint,
  type ProviderFinishReason,
  type ProviderMessage,
  type ProviderReasoning,
  type ProviderToolCall,
} from "./provider"
import { RuntimeStorage } from "./storage"
import { protocolVersion, type MainMessage, type WorkerMessage } from "./types"
import {
  browserAgents,
  browserToolsForAgent,
  defaultBrowserAgentName,
  executeBrowserTool,
  findBrowserAgent,
  type BrowserAgentName,
} from "./tools"
import {
  findWorkspaceEntries,
  listWorkspaceEntries,
  normalizeWorkspacePath,
  workspaceDirectory,
  workspaceMime,
} from "./workspace"
import { createWorkspaceBundle, readWorkspaceBundle } from "../workspace-import"

const directory = workspaceDirectory
const projectID = "browser"
const runtimeVersion = "1.18.5-browser"

const catalog = new BrowserCatalog()
// WebKit hangs while cloning non-extractable CryptoKeys into IndexedDB, so keep its vault in memory.
const webkit = /AppleWebKit/.test(navigator.userAgent) && !/(?:Chrome|Chromium|Edg)\//.test(navigator.userAgent)
const storage = new RuntimeStorage({
  persistCredentials: !self.location.hostname.endsWith(".github.io") && !webkit,
})
const requests = new Map<string, AbortController>()
const active = new Map<string, AbortController>()
const claimed = new Set<string>()
let eventSequence = 0
let identifierTime = 0
let identifierSequence = 0
let releaseRuntimeLock = () => {}

type ConnectedProviderDetail = {
  providerID: BrowserProviderID
  custom?: CustomCatalogModel
}

function json(data: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  })
}

function id(prefix: string) {
  const now = Math.max(Date.now(), identifierTime)
  identifierSequence = now === identifierTime ? identifierSequence + 1 : 0
  identifierTime = now
  return `${prefix}_${now.toString(36)}${identifierSequence.toString(36).padStart(4, "0")}${crypto.randomUUID().replaceAll("-", "").slice(0, 6)}`
}

function publish(type: string, properties: Record<string, unknown>) {
  eventSequence += 1
  const event = {
    directory,
    project: projectID,
    payload: {
      id: `evt_${eventSequence.toString(36)}`,
      type,
      properties,
    },
  } as GlobalEvent
  post({ version: protocolVersion, type: "event", event })
}

async function connectedProviderDetails(): Promise<ConnectedProviderDetail[]> {
  const connected = new Set(storage.connectedProviders())
  const values = await Promise.all(
    browserProviderIDs.map(async (providerID): Promise<ConnectedProviderDetail | undefined> => {
      if (!connected.has(providerID)) return
      const credential = await storage.credential(providerID).catch(() => undefined)
      if (!credential) return
      if (providerID !== "openai-compatible") return { providerID }
      const modelID = storage.modelDefault(providerID)
      const endpoint = credential.metadata.endpoint
      if (!modelID || !endpoint) return
      return { providerID, custom: { id: modelID, endpoint } satisfies CustomCatalogModel }
    }),
  )
  return values.filter((item) => item !== undefined)
}

function connectedDefaults(details: ConnectedProviderDetail[]) {
  return Object.fromEntries(
    details.flatMap((item) => {
      const modelID = catalog.defaultModel(item.providerID, storage.modelDefault(item.providerID))
      if (!modelID) return []
      return [[item.providerID, modelID]]
    }),
  )
}

function selectedModel(connected: Set<BrowserProviderID>) {
  const selected = storage.selectedModel()
  if (!selected || !isBrowserProviderID(selected.providerID)) return
  if (!connected.has(selected.providerID)) return
  if (selected.providerID === "openai-compatible") {
    if (storage.modelDefault(selected.providerID) !== selected.modelID) return
    return selected
  }
  if (!catalog.model(selected.providerID, selected.modelID)) return
  return selected
}

async function ensureSelectedModel() {
  const details = await connectedProviderDetails()
  const connected = new Set(details.map((item) => item.providerID))
  let changed = false
  details.forEach((item) => {
    const modelID =
      item.providerID === "openai-compatible"
        ? item.custom?.id
        : catalog.defaultModel(item.providerID, storage.modelDefault(item.providerID))
    if (!modelID || storage.modelDefault(item.providerID) === modelID) return
    storage.setModelDefault(item.providerID, modelID)
    changed = true
  })
  if (!selectedModel(connected)) {
    const first = details.find((item) =>
      item.providerID === "openai-compatible" ? Boolean(item.custom) : Boolean(catalog.defaultModel(item.providerID)),
    )
    const modelID = first
      ? first.providerID === "openai-compatible"
        ? first.custom?.id
        : catalog.defaultModel(first.providerID, storage.modelDefault(first.providerID))
      : undefined
    storage.selectModel(first && modelID ? { providerID: first.providerID, modelID } : undefined)
    changed = true
  }
  if (changed) await storage.save()
}

async function handle(request: Request) {
  const url = new URL(request.url)
  if (url.origin !== "https://opencode.browser") return json({ message: "Invalid runtime origin" }, { status: 400 })
  const path = url.pathname
  const method = request.method

  if (method === "GET" && path === "/path")
    return json({ home: "/home/browser", state: "/state", config: "/config", worktree: directory, directory })
  if (method === "GET" && path === "/project/current")
    return json({
      id: projectID,
      worktree: directory,
      time: { created: 1, updated: Date.now() },
      sandboxes: [],
    })
  if (method === "GET" && path === `/project/${projectID}/directories`) return json([{ directory }])

  if (method === "GET" && path === "/config/providers") {
    const details = await connectedProviderDetails()
    const providers = details.map((item) => catalog.legacyProvider(item.providerID, item.custom))
    return json({
      providers,
      default: connectedDefaults(details),
    })
  }
  if (method === "GET" && path === "/provider") {
    const details = await connectedProviderDetails()
    const connected = new Set(details.map((item) => item.providerID))
    return json({
      all: browserProviderIDs.map((providerID) =>
        catalog.legacyProvider(providerID, details.find((item) => item.providerID === providerID)?.custom),
      ),
      default: Object.fromEntries(
        browserProviderIDs.flatMap((providerID) => {
          const detail = details.find((item) => item.providerID === providerID)
          if (providerID === "openai-compatible" && !detail?.custom) return []
          const preferred = storage.modelDefault(providerID)
          const modelID = catalog.defaultModel(providerID, preferred)
          if (!modelID) return []
          return [[providerID, modelID]]
        }),
      ),
      connected: browserProviderIDs.filter((providerID) => connected.has(providerID)),
    })
  }
  if (method === "GET" && path === "/provider/auth") return json(providerAuthMethods())
  if (method === "PUT" && path.startsWith("/auth/"))
    return setCredential(decodeURIComponent(path.slice("/auth/".length)), request)
  if (method === "DELETE" && path.startsWith("/auth/"))
    return removeCredential(decodeURIComponent(path.slice("/auth/".length)))
  if (method === "POST" && path === "/instance/dispose") return json(true)

  if (method === "GET" && path === "/agent") return json(browserAgents)
  if (method === "GET" && path === "/config") {
    const details = await connectedProviderDetails()
    const selected = selectedModel(new Set(details.map((item) => item.providerID)))
    return json({
      default_agent: defaultBrowserAgentName,
      ...(selected ? { model: `${selected.providerID}/${selected.modelID}` } : {}),
    })
  }

  if (method === "GET" && path === "/session") return listSessions(url)
  if (method === "POST" && path === "/session") return createSession(request)

  const sessionPath = /^\/session\/([^/]+)(?:\/(.*))?$/.exec(path)
  if (sessionPath) {
    const sessionID = decodeURIComponent(sessionPath[1] ?? "")
    const action = sessionPath[2]
    if (method === "GET" && !action) return getSession(sessionID)
    if (method === "PATCH" && !action) return updateSession(sessionID, request)
    if (method === "DELETE" && !action) return deleteSession(sessionID)
    if (method === "GET" && action === "message") {
      const limit = Number(url.searchParams.get("limit") ?? 100)
      return json(storage.messages(sessionID).slice(-Math.max(1, Number.isFinite(limit) ? limit : 100)))
    }
    if (method === "POST" && action === "message") return prompt(sessionID, request)
    if (method === "POST" && action === "abort") return abort(sessionID)
    if (method === "GET" && action === "diff") return json(storage.sessionDiff(sessionID))
    if (method === "GET" && (action === "todo" || action === "children")) return json([])
  }

  if (method === "GET" && path === "/session/status")
    return json(Object.fromEntries([...active.keys()].map((sessionID) => [sessionID, { type: "busy" }])))

  if (
    method === "GET" &&
    ["/command", "/lsp", "/formatter", "/experimental/workspace", "/experimental/workspace/status"].includes(path)
  )
    return json([])
  if (method === "GET" && ["/mcp", "/experimental/resource"].includes(path)) return json({})
  if (method === "GET" && path === "/experimental/capabilities") return json({ backgroundSubagents: false })
  if (method === "GET" && path === "/experimental/console")
    return json({ consoleManagedProviders: [], switchableOrgCount: 0 })
  if (method === "GET" && path === "/vcs") return json({ branch: "browser", default_branch: "browser" })
  if (method === "GET" && path === "/vcs/diff") return json(workspaceDiff())
  if (method === "GET" && path === "/vcs/diff/raw")
    return new Response(
      workspaceDiff()
        .flatMap((file) => (file.patch ? [file.patch] : []))
        .join("\n"),
      {
        headers: { "content-type": "text/plain; charset=utf-8" },
      },
    )

  if (path === "/browser/workspace") {
    if (method === "GET") {
      const files = storage.workspaceFiles()
      return new Response(createWorkspaceBundle(files), {
        headers: {
          "content-type": "application/vnd.opencode.workspace+json",
          "x-opencode-file-count": String(files.length),
        },
      })
    }
    if (method === "PUT") return importWorkspace(request)
    if (method === "DELETE") {
      storage.replaceWorkspaceFiles([])
      await storage.save()
      return json({ count: 0 })
    }
  }

  if (method === "GET" && path === "/api/fs/find") {
    const type = url.searchParams.get("type")
    const limit = Number(url.searchParams.get("limit") ?? 20)
    const entries = findWorkspaceEntries(
      storage.workspaceFiles(),
      url.searchParams.get("query") ?? "",
      type === "file" || type === "directory" ? type : undefined,
      Number.isFinite(limit) ? limit : 20,
    )
    return json({ location: runtimeLocation(), data: entries })
  }
  if (method === "GET" && path === "/api/fs/list") {
    try {
      return json({
        location: runtimeLocation(),
        data: listWorkspaceEntries(storage.workspaceFiles(), url.searchParams.get("path") ?? ""),
      })
    } catch (error) {
      return json({ message: error instanceof Error ? error.message : String(error) }, { status: 400 })
    }
  }
  if (method === "GET" && path.startsWith("/api/fs/read/")) {
    try {
      const filePath = normalizeWorkspacePath(decodeURIComponent(path.slice("/api/fs/read/".length)))
      const file = storage.workspaceFile(filePath)
      if (!file) return json({ message: `File not found: ${filePath}` }, { status: 404 })
      return new Response(new TextEncoder().encode(file.content), {
        headers: { "content-type": `${workspaceMime(file.path)}; charset=utf-8` },
      })
    } catch (error) {
      return json({ message: error instanceof Error ? error.message : String(error) }, { status: 400 })
    }
  }

  if (method === "GET" && path === "/api/location") return json({ directory, project: { id: projectID, directory } })
  if (method === "GET" && path === "/api/provider") {
    const details = await connectedProviderDetails()
    return json({
      location: runtimeLocation(),
      data: details.map((item) => catalog.currentProvider(item.providerID, item.custom?.endpoint)),
    })
  }
  if (method === "GET" && path.startsWith("/api/provider/")) {
    const providerID = decodeURIComponent(path.slice("/api/provider/".length))
    const detail = (await connectedProviderDetails()).find((item) => item.providerID === providerID)
    if (!detail)
      return json(
        { _tag: "ProviderNotFoundError", providerID, message: `Provider not found: ${providerID}` },
        { status: 404 },
      )
    return json({
      location: runtimeLocation(),
      data: catalog.currentProvider(detail.providerID, detail.custom?.endpoint),
    })
  }
  if (method === "GET" && path === "/api/model") {
    const details = await connectedProviderDetails()
    return json({
      location: runtimeLocation(),
      data: details.flatMap((item) => catalog.currentModels(item.providerID, item.custom)),
    })
  }
  if (method === "GET" && path === "/api/integration") {
    const connected = new Set((await connectedProviderDetails()).map((item) => item.providerID))
    return json({
      location: runtimeLocation(),
      data: browserProviderIDs.map((providerID) => catalog.integration(providerID, connected.has(providerID))),
    })
  }
  if (method === "GET" && ["/api/agent", "/api/command", "/api/skill", "/api/reference"].includes(path))
    return json({ location: { directory, project: { id: projectID, directory } }, data: [] })

  return json(
    { name: "NotFoundError", message: `Unsupported browser runtime endpoint: ${method} ${path}` },
    { status: 404 },
  )
}

function workspaceDiff() {
  const session = storage.snapshot().sessions.toSorted((left, right) => right.time.updated - left.time.updated)[0]
  return session ? storage.sessionDiff(session.id) : []
}

async function setCredential(providerID: string, request: Request) {
  if (!isBrowserProviderID(providerID)) return authError(providerID, "providerID", "Unknown browser provider")
  const body = await request.json().then(record, () => undefined)
  if (!body) return authError(providerID, "auth", "Authentication payload must be a JSON object")
  if (body.type !== undefined && body.type !== "api")
    return authError(providerID, "type", "The browser runtime supports API key authentication only")
  const metadata = record(body?.metadata)
  if (body.metadata !== undefined && !metadata)
    return authError(providerID, "metadata", "Credential metadata must be a JSON object")
  if (metadata?.model !== undefined && typeof metadata.model !== "string")
    return authError(providerID, "model", "The model ID must be a string")
  if (metadata?.endpoint !== undefined && typeof metadata.endpoint !== "string")
    return authError(providerID, "endpoint", "The endpoint must be a string")
  const key = typeof body?.key === "string" ? body.key.trim() : ""
  const model = typeof metadata?.model === "string" ? metadata.model.trim() : ""
  const endpoint = typeof metadata?.endpoint === "string" ? metadata.endpoint.trim() : undefined
  if (!key) return authError(providerID, "key", "An API key is required")
  if (key.length > 16_384) return authError(providerID, "key", "The API key is too long")
  let normalizedEndpoint: string | undefined
  let modelID: string | undefined
  if (providerID === "openai-compatible") {
    if (!endpoint) return authError(providerID, "endpoint", "A Chat Completions endpoint is required")
    if (!model) return authError(providerID, "model", "A model ID is required")
    if (model.length > 200 || /[\u0000-\u001f\u007f]/.test(model))
      return authError(providerID, "model", "The model ID is invalid")
    try {
      normalizedEndpoint = validateCustomEndpoint(endpoint)
    } catch (error) {
      return authError(providerID, "endpoint", error instanceof Error ? error.message : String(error))
    }
    modelID = model
  } else {
    if (endpoint !== undefined)
      return authError(providerID, "endpoint", "Standard browser providers use a fixed trusted endpoint")
    if (model && !catalog.model(providerID, model))
      return authError(providerID, "model", `Model is not available for ${providerID}: ${model}`)
    modelID = catalog.defaultModel(providerID, model || storage.modelDefault(providerID))
  }
  if (!modelID) return authError(providerID, "model", "No compatible model is available")
  const selected = storage.selectedModel()
  await storage.setCredential(providerID, key, normalizedEndpoint ? { endpoint: normalizedEndpoint } : {})
  storage.setModelDefault(providerID, modelID, !selected || selected.providerID === providerID)
  await storage.save()
  publish("integration.connection.updated", { integrationID: providerID })
  publish("integration.updated", {})
  publish("catalog.updated", {})
  return json(true)
}

async function removeCredential(providerID: string) {
  if (!isBrowserProviderID(providerID)) return authError(providerID, "providerID", "Unknown browser provider")
  await storage.removeCredential(providerID)
  await ensureSelectedModel()
  publish("integration.connection.updated", { integrationID: providerID })
  publish("integration.updated", {})
  publish("catalog.updated", {})
  return json(true)
}

function authError(providerID: string, field: string, message: string) {
  return json({ name: "ProviderAuthValidationFailed", data: { providerID, field, message } }, { status: 400 })
}

function listSessions(url: URL) {
  const search = url.searchParams.get("search")?.toLowerCase()
  const start = Number(url.searchParams.get("start") ?? 0)
  const limit = Number(url.searchParams.get("limit") ?? 100)
  return json(
    storage
      .snapshot()
      .sessions.filter((session) => !search || session.title.toLowerCase().includes(search))
      .filter((session) => !start || session.time.updated >= start)
      .toSorted((left, right) => right.time.updated - left.time.updated)
      .slice(0, Number.isFinite(limit) ? limit : 100),
  )
}

async function createSession(request: Request) {
  const body = record(await request.json())
  const requestedAgent = body?.agent === undefined ? defaultBrowserAgentName : body.agent
  const selectedAgent = findBrowserAgent(requestedAgent)
  if (!selectedAgent) return invalidAgent(requestedAgent)
  const model = record(body?.model)
  const now = Date.now()
  const session: Session = {
    id: id("ses"),
    slug: crypto.randomUUID().slice(0, 8),
    projectID,
    directory,
    title: typeof body?.title === "string" ? body.title : "New session",
    agent: selectedAgent.name,
    model:
      typeof model?.providerID === "string" && typeof model.id === "string"
        ? { providerID: model.providerID, id: model.id }
        : undefined,
    version: runtimeVersion,
    time: { created: now, updated: now },
  }
  storage.upsertSession(session)
  storage.ensureSessionBaseline(session.id)
  await storage.save()
  publish("session.created", { sessionID: session.id, info: session })
  publish("session.updated", { sessionID: session.id, info: session })
  return json(session)
}

function getSession(sessionID: string) {
  const session = storage.snapshot().sessions.find((item) => item.id === sessionID)
  if (!session) return json({ name: "NotFoundError", message: "Session not found" }, { status: 404 })
  return json(session)
}

async function updateSession(sessionID: string, request: Request) {
  const session = storage.snapshot().sessions.find((item) => item.id === sessionID)
  if (!session) return json({ name: "NotFoundError", message: "Session not found" }, { status: 404 })
  const body = record(await request.json())
  if (typeof body?.title === "string" && body.title.trim()) session.title = body.title.trim()
  session.time.updated = Date.now()
  storage.upsertSession(session)
  await storage.save()
  publish("session.updated", { sessionID, info: session })
  return json(session)
}

async function deleteSession(sessionID: string) {
  const session = storage.snapshot().sessions.find((item) => item.id === sessionID)
  if (!session) return json(false)
  active.get(sessionID)?.abort()
  storage.deleteSession(sessionID)
  await storage.save()
  publish("session.deleted", { sessionID, info: session })
  return json(true)
}

async function prompt(sessionID: string, request: Request) {
  if (claimed.has(sessionID) || active.has(sessionID))
    return json({ name: "BusyError", message: "Session is already running" }, { status: 409 })
  const controller = new AbortController()
  claimed.add(sessionID)
  active.set(sessionID, controller)
  request.signal.addEventListener("abort", () => controller.abort(), { once: true })
  try {
    return await runPrompt(sessionID, request, controller)
  } finally {
    claimed.delete(sessionID)
    if (active.get(sessionID) === controller) active.delete(sessionID)
    if (sessionExists(sessionID)) publish("session.status", { sessionID, status: { type: "idle" } })
  }
}

async function runPrompt(sessionID: string, request: Request, controller: AbortController) {
  const session = storage.snapshot().sessions.find((item) => item.id === sessionID)
  if (!session) return json({ name: "NotFoundError", message: "Session not found" }, { status: 404 })
  storage.ensureSessionBaseline(sessionID)
  const body = record(await request.json())
  const requestedAgent = body?.agent === undefined ? (session.agent ?? defaultBrowserAgentName) : body.agent
  const selectedAgent = findBrowserAgent(requestedAgent)
  if (!selectedAgent) return invalidAgent(requestedAgent)
  const model = record(body?.model)
  const providerID = typeof model?.providerID === "string" ? model.providerID : session.model?.providerID
  const modelID = typeof model?.modelID === "string" ? model.modelID : session.model?.id
  if (!providerID || !modelID) return json({ name: "ModelError", message: "No model selected" }, { status: 400 })
  if (!isBrowserProviderID(providerID))
    return json({ name: "ModelError", message: `Unsupported browser provider: ${providerID}` }, { status: 400 })
  const credential = await storage.credential(providerID).catch(() => undefined)
  if (!credential) return json({ name: "ProviderAuthError", message: "Provider is not connected" }, { status: 401 })
  const modelAvailable =
    providerID === "openai-compatible"
      ? storage.modelDefault(providerID) === modelID && Boolean(credential.metadata.endpoint)
      : Boolean(catalog.model(providerID, modelID))
  if (!modelAvailable)
    return json({ name: "ModelError", message: `Model is not available: ${providerID}/${modelID}` }, { status: 400 })
  if (!sessionExists(sessionID)) return json({ name: "NotFoundError", message: "Session was deleted" }, { status: 404 })
  const parts = Array.isArray(body?.parts) ? body.parts.map(record).filter((part) => part !== undefined) : []
  const text = parts
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => String(part?.text))
    .join("\n")
  const files = parts.filter((part) => part?.type === "file" && typeof part.url === "string")
  if (!text.trim() && files.length === 0)
    return json({ name: "PromptError", message: "Prompt is empty" }, { status: 400 })

  const now = Date.now()
  const user: UserMessage = {
    id: id("msg"),
    sessionID,
    role: "user",
    time: { created: now },
    agent: selectedAgent.name,
    model: { providerID, modelID },
  }
  const fileParts = files.map(
    (part): FilePart => ({
      id: id("prt"),
      sessionID,
      messageID: user.id,
      type: "file",
      mime: typeof part.mime === "string" ? part.mime : "text/plain",
      filename: typeof part.filename === "string" ? part.filename : undefined,
      url: String(part.url),
    }),
  )
  let contextBytes = 0
  const fileContexts = fileParts.flatMap((part) => {
    const context = workspaceFileContext(part)
    const remaining = 256 * 1024 - contextBytes
    if (remaining <= 0) return []
    contextBytes += Math.min(context.length, remaining)
    return [
      context.length > remaining ? `${context.slice(0, remaining)}\n... attachment context limit reached ...` : context,
    ]
  })
  const userParts: Part[] = [
    ...(text ? ([{ id: id("prt"), sessionID, messageID: user.id, type: "text", text }] satisfies TextPart[]) : []),
    ...fileParts,
    ...fileContexts.map(
      (content): TextPart => ({
        id: id("prt"),
        sessionID,
        messageID: user.id,
        type: "text",
        text: content,
        synthetic: true,
      }),
    ),
  ]
  storage.upsertMessage({ info: user, parts: userParts })
  storage.setModelDefault(providerID, modelID, true)
  session.model = { providerID, id: modelID }
  session.agent = user.agent
  session.time.updated = now
  if (session.title === "New session")
    session.title = text.trim().replace(/\s+/g, " ").slice(0, 60) || files[0]?.filename?.toString() || "File prompt"
  storage.upsertSession(session)
  await storage.save()
  publish("message.updated", { sessionID, info: user })
  userParts.forEach((part) => publish("message.part.updated", { sessionID, time: now, part }))
  publish("session.updated", { sessionID, info: session })
  publish("session.status", { sessionID, status: { type: "busy" } })

  const requestedTools = record(body?.tools)
  const tools = browserToolsForAgent(selectedAgent.name).filter((tool) => requestedTools?.[tool.name] !== false)
  const customSystem = typeof body?.system === "string" && body.system.trim() ? body.system.trim() : undefined
  let last: { info: AssistantMessage; parts: Part[] } | undefined
  try {
    for (let turn = 0; turn < 16; turn++) {
      const messages = providerMessages(sessionID)
      const assistant: AssistantMessage = {
        id: id("msg"),
        sessionID,
        role: "assistant",
        time: { created: Date.now() },
        parentID: user.id,
        modelID,
        providerID,
        mode: selectedAgent.name,
        agent: selectedAgent.name,
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      }
      const assistantParts: Part[] = []
      const calls: { call: ProviderToolCall; part: ToolPart }[] = []
      let textPart: TextPart | undefined
      let providerFinish: ProviderFinishReason | undefined
      last = { info: assistant, parts: assistantParts }
      storage.upsertMessage(last)
      await storage.save()
      publish("message.updated", { sessionID, info: assistant })

      assistant.tokens.input = estimateTokens(providerText(messages))
      for await (const event of streamProvider({
        providerID,
        model: modelID,
        reasoning: providerID === "openai" ? catalog.model(providerID, modelID)?.reasoning : undefined,
        key: credential.key,
        endpoint: providerID === "openai-compatible" ? credential.metadata.endpoint : undefined,
        system: customSystem
          ? `${systemContext(selectedAgent.name)}\n\nUser-provided instructions:\n${customSystem}`
          : systemContext(selectedAgent.name),
        messages,
        tools,
        signal: controller.signal,
      })) {
        if (event.type === "text") {
          if (!textPart) {
            textPart = {
              id: id("prt"),
              sessionID,
              messageID: assistant.id,
              type: "text",
              text: "",
              time: { start: Date.now() },
            }
            assistantParts.push(textPart)
            storage.upsertMessage(last)
            publish("message.part.updated", { sessionID, time: Date.now(), part: textPart })
          }
          textPart.text += event.delta
          publish("message.part.delta", {
            sessionID,
            messageID: assistant.id,
            partID: textPart.id,
            field: "text",
            delta: event.delta,
          })
          continue
        }
        if (event.type === "reasoning") {
          const part: ReasoningPart = {
            id: id("prt"),
            sessionID,
            messageID: assistant.id,
            type: "reasoning",
            text: event.reasoning.text,
            metadata: event.reasoning.metadata,
            time: { start: Date.now(), end: Date.now() },
          }
          assistantParts.push(part)
          storage.upsertMessage(last)
          await storage.save()
          publish("message.part.updated", { sessionID, time: Date.now(), part })
          continue
        }
        if (event.type === "finish") {
          providerFinish = event.reason
          continue
        }
        const part: ToolPart = {
          id: id("prt"),
          sessionID,
          messageID: assistant.id,
          type: "tool",
          callID: event.call.id,
          tool: event.call.name,
          state: { status: "pending", input: event.call.input, raw: JSON.stringify(event.call.input) },
          metadata: event.call.metadata,
        }
        calls.push({ call: event.call, part })
        assistantParts.push(part)
        storage.upsertMessage(last)
        await storage.save()
        publish("message.part.updated", { sessionID, time: Date.now(), part })
      }

      if (providerFinish === "tool-calls" && !calls.length)
        throw new Error("The provider ended for tool calls without returning a tool call")
      for (const item of calls) {
        if (controller.signal.aborted || !sessionExists(sessionID))
          throw new DOMException("The operation was aborted", "AbortError")
        const started = Date.now()
        item.part.state = { status: "running", input: item.call.input, time: { start: started } }
        storage.upsertMessage(last)
        await storage.save()
        publish("message.part.updated", { sessionID, time: started, part: item.part })
        try {
          if (["write", "edit", "delete"].includes(item.call.name) && typeof item.call.input.filePath === "string")
            storage.captureSessionFile(sessionID, item.call.input.filePath)
          const result = await executeBrowserTool(storage, selectedAgent.name, item.call.name, item.call.input)
          item.part.state = {
            status: "completed",
            input: item.call.input,
            output: result.output,
            title: result.title,
            metadata: result.metadata,
            time: { start: started, end: Date.now() },
          }
        } catch (error) {
          item.part.state = {
            status: "error",
            input: item.call.input,
            error: error instanceof Error ? error.message : String(error),
            time: { start: started, end: Date.now() },
          }
        }
        storage.upsertMessage(last)
        await storage.save()
        publish("message.part.updated", { sessionID, time: Date.now(), part: item.part })
        if (["write", "edit", "delete"].includes(item.call.name)) {
          publish("session.diff", { sessionID, diff: storage.sessionDiff(sessionID) })
        }
      }

      const completed = Date.now()
      assistant.time.completed = completed
      assistant.finish = calls.length ? "tool-calls" : (providerFinish ?? "stop")
      if (!calls.length && providerFinish === "length") assistant.error = { name: "MessageOutputLengthError", data: {} }
      if (!calls.length && providerFinish === "content-filter")
        assistant.error = { name: "ContentFilterError", data: { message: "The provider blocked this response" } }
      assistant.tokens.output = estimateTokens(textPart?.text ?? "")
      assistant.tokens.reasoning = estimateTokens(
        assistantParts
          .filter((part): part is ReasoningPart => part.type === "reasoning")
          .map((part) => part.text)
          .join("\n"),
      )
      if (textPart) {
        textPart.time = { start: textPart.time?.start ?? assistant.time.created, end: completed }
        publish("message.part.updated", { sessionID, time: completed, part: textPart })
      }
      storage.completeAssistant(assistant.id, assistant, assistantParts)
      await storage.save()
      publish("message.updated", { sessionID, info: assistant })
      if (!calls.length) break
      if (turn === 15) throw new Error("The browser agent exceeded the 16-turn tool limit")
    }
  } catch (error) {
    const aborted = controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")
    if (last && sessionExists(sessionID)) {
      last.info.time.completed = Date.now()
      last.info.finish = "error"
      last.info.error = aborted
        ? { name: "MessageAbortedError", data: { message: "The operation was aborted" } }
        : {
            name: "APIError",
            data:
              error instanceof ProviderHTTPError
                ? {
                    message: error.message,
                    statusCode: error.status,
                    isRetryable: error.isRetryable,
                    responseHeaders: error.responseHeaders,
                    responseBody: error.responseBody,
                    metadata: { providerID, modelID, code: error.code },
                  }
                : error instanceof ProviderTransportError
                  ? {
                      message: error.message,
                      isRetryable: false,
                      metadata: {
                        providerID,
                        modelID,
                        code: error.code,
                        phase: error.phase,
                        browserMessage: error.browserMessage,
                      },
                    }
                  : {
                      message: error instanceof Error ? error.message : String(error),
                      isRetryable: false,
                      metadata: { providerID, modelID },
                    },
          }
      last.parts.forEach((part) => {
        if (part.type !== "tool" || (part.state.status !== "pending" && part.state.status !== "running")) return
        const start = part.state.status === "running" ? part.state.time.start : last!.info.time.created
        part.state = {
          status: "error",
          input: part.state.input,
          error: aborted ? "The operation was aborted" : "The provider turn failed before the tool could run",
          time: { start, end: last!.info.time.completed! },
        }
        publish("message.part.updated", { sessionID, time: Date.now(), part })
      })
      storage.completeAssistant(last.info.id, last.info, last.parts)
      await storage.save()
      publish("message.updated", { sessionID, info: last.info })
    }
  }

  if (!sessionExists(sessionID)) return json(last ?? { deleted: true })
  session.time.updated = Date.now()
  storage.upsertSession(session)
  await storage.save()
  publish("session.updated", { sessionID, info: session })
  if (!last) return json({ name: "RuntimeError", message: "The provider returned no response" }, { status: 500 })
  return json(last)
}

function providerMessages(sessionID: string): ProviderMessage[] {
  const recent = storage.messages(sessionID).slice(-100)
  const firstUser = recent.findIndex((message) => message.info.role === "user")
  if (firstUser === -1) return []
  return recent.slice(firstUser).flatMap<ProviderMessage>((message) => {
    const content = message.parts
      .filter((part): part is TextPart => part.type === "text")
      .map((part) => part.text)
      .join("\n")
    if (message.info.role === "user") return content ? [{ role: "user", content }] : []
    const tools = message.parts.filter((part): part is ToolPart => part.type === "tool")
    const reasoning = message.parts.filter((part): part is ReasoningPart => part.type === "reasoning")
    const substantive = Boolean(content.trim() || tools.some((part) => part.state.status === "completed"))
    if (message.info.error && (message.info.error.name !== "MessageAbortedError" || !substantive)) return []
    return [
      {
        role: "assistant",
        content,
        toolCalls: tools.map(providerToolCall),
        reasoning: reasoning.map((part) => ({
          text: part.text,
          metadata: providerReasoningMetadata(part),
        })),
      },
      ...tools.flatMap<ProviderMessage>((part) => {
        if (part.state.status === "completed")
          return [{ role: "tool", callID: part.callID, name: part.tool, content: part.state.output }]
        if (part.state.status === "error")
          return [{ role: "tool", callID: part.callID, name: part.tool, content: part.state.error, error: true }]
        return []
      }),
    ]
  })
}

function providerReasoningMetadata(part: ReasoningPart): ProviderReasoning["metadata"] {
  const openai = record(part.metadata?.openai)
  if (typeof openai?.itemID !== "string" || !openai.itemID) return
  return {
    openai: {
      itemID: openai.itemID,
      encryptedContent:
        typeof openai.encryptedContent === "string" || openai.encryptedContent === null
          ? openai.encryptedContent
          : undefined,
    },
  }
}

function providerToolCall(part: ToolPart): ProviderToolCall {
  return {
    id: part.callID,
    name: part.tool,
    input: part.state.input,
    metadata:
      typeof part.metadata?.thoughtSignature === "string"
        ? { thoughtSignature: part.metadata.thoughtSignature }
        : undefined,
  }
}

function workspaceFileContext(part: FilePart) {
  try {
    const url = new URL(part.url)
    const path = normalizeWorkspacePath(decodeURIComponent(url.pathname))
    const file = storage.workspaceFile(path)
    if (file) {
      const start = Math.max(1, Number(url.searchParams.get("start") ?? 1) || 1)
      const requestedEnd = Number(url.searchParams.get("end"))
      const lines = file.content.split("\n")
      const end = Number.isFinite(requestedEnd) && requestedEnd >= start ? requestedEnd : lines.length
      const content = lines.slice(start - 1, end).join("\n")
      const bounded =
        content.length > 128 * 1024 ? `${content.slice(0, 128 * 1024)}\n... file context truncated ...` : content
      return `<file path=${JSON.stringify(path)} lines="${start}-${Math.min(end, lines.length)}">\n${bounded}\n</file>`
    }
    const prefix = path ? `${path}/` : ""
    const entries = storage
      .workspaceFiles()
      .filter((item) => item.path.startsWith(prefix))
      .slice(0, 500)
    if (entries.length)
      return `<directory path=${JSON.stringify(path || ".")}>\n${entries.map((item) => item.path).join("\n")}\n</directory>`
    return `<file path=${JSON.stringify(path)}>File is no longer available.</file>`
  } catch {
    return `<file path=${JSON.stringify(part.filename ?? "unknown")}>File URL is invalid.</file>`
  }
}

function providerText(messages: ProviderMessage[]) {
  return messages
    .map((message) => {
      if (message.role === "tool") return message.content
      if (message.role === "assistant")
        return `${message.content}\n${message.toolCalls.map((call) => JSON.stringify(call.input)).join("\n")}`
      return message.content
    })
    .join("\n")
}

function systemContext(agent: BrowserAgentName) {
  const files = storage.workspaceFiles()
  const manifest = files
    .slice(0, 200)
    .map((file) => `- ${JSON.stringify(file.path)}`)
    .join("\n")
  const remaining = files.length > 200 ? `\n- ... ${files.length - 200} more files` : ""
  return [
    agent === "plan"
      ? "You are OpenCode Plan running entirely in a browser with a persistent virtual workspace rooted at /workspace."
      : "You are OpenCode Build running entirely in a browser with a persistent virtual workspace rooted at /workspace.",
    agent === "plan"
      ? "Inspect the workspace and produce a clear implementation plan. You are read-only: do not create, edit, or delete files."
      : "Use the provided workspace tools to inspect and modify files and complete the requested implementation.",
    "There is no shell, process, host filesystem, or implicit network access.",
    "Paths must stay inside /workspace. The grep tool performs literal text search; use glob for filename patterns.",
    "Preserve user data, report tool errors accurately, and never claim access to capabilities that were not provided.",
    files.length ? `Current workspace files:\n${manifest}${remaining}` : "The workspace is currently empty.",
  ].join("\n\n")
}

function invalidAgent(name: unknown) {
  return json(
    {
      _tag: "InvalidRequestError",
      message: `Agent not found: "${String(name)}". Available agents: build, plan`,
      field: "agent",
    },
    { status: 400 },
  )
}

function abort(sessionID: string) {
  active.get(sessionID)?.abort()
  return json(true)
}

function sessionExists(sessionID: string) {
  return storage.snapshot().sessions.some((session) => session.id === sessionID)
}

function estimateTokens(value: string) {
  return Math.ceil(value.length / 4)
}

function runtimeLocation() {
  return { directory, project: { id: projectID, directory } }
}

async function importWorkspace(request: Request) {
  const result = await readWorkspaceBundle(await request.blob()).then(
    (bundle) => ({ bundle }),
    (error: unknown) => ({ error: error instanceof Error ? error : new Error(String(error)) }),
  )
  if ("error" in result) return json({ message: result.error.message }, { status: 400 })
  const input = result.bundle.files
  const encoder = new TextEncoder()
  const files = new Map<string, { path: string; content: string; updated: number }>()
  let total = 0
  try {
    input.forEach((value) => {
      const file = record(value)
      if (typeof file?.path !== "string" || typeof file.content !== "string")
        throw new Error("Workspace files require string path and content fields")
      const path = normalizeWorkspacePath(file.path)
      if (!path) throw new Error("Workspace file paths cannot be empty")
      const bytes = encoder.encode(file.content).byteLength
      if (bytes > 2 * 1024 * 1024) throw new Error(`Workspace file exceeds the 2 MiB limit: ${path}`)
      const previous = files.get(path)
      total += bytes - (previous ? encoder.encode(previous.content).byteLength : 0)
      if (total > 50 * 1024 * 1024) throw new Error("The browser workspace is limited to 50 MiB")
      files.set(path, { path, content: file.content, updated: Date.now() })
    })
  } catch (error) {
    return json({ message: error instanceof Error ? error.message : String(error) }, { status: 400 })
  }
  storage.replaceWorkspaceFiles([...files.values()])
  await storage.save()
  return json({ count: files.size })
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return
  return value as Record<string, unknown>
}

function post(message: WorkerMessage, transfer: Transferable[] = []) {
  self.postMessage(message, transfer)
}

async function respond(message: Extract<MainMessage, { type: "request" }>) {
  const controller = new AbortController()
  requests.set(message.id, controller)
  try {
    const response = await handle(
      new Request(message.request.url, {
        method: message.request.method,
        headers: message.request.headers,
        body: message.request.body,
        signal: controller.signal,
      }),
    )
    const body = await response.arrayBuffer()
    post(
      {
        version: protocolVersion,
        type: "response",
        id: message.id,
        status: response.status,
        statusText: response.statusText,
        headers: [...response.headers.entries()],
        body,
      },
      [body],
    )
  } catch (error) {
    post({
      version: protocolVersion,
      type: "error",
      id: message.id,
      name: error instanceof Error ? error.name : "Error",
      message: error instanceof Error ? error.message : String(error),
    })
  } finally {
    requests.delete(message.id)
  }
}

self.addEventListener("message", (event: MessageEvent<MainMessage>) => {
  const message = event.data
  if (message.version !== protocolVersion) return
  if (message.type === "request") void respond(message)
  if (message.type === "abort") requests.get(message.id)?.abort()
  if (message.type === "dispose") {
    for (const controller of requests.values()) controller.abort()
    for (const controller of active.values()) controller.abort()
    storage.close()
    releaseRuntimeLock()
    self.close()
  }
})

acquireRuntimeLock()
  .then(async () => {
    await storage.initialize()
    await ensureSelectedModel()
  })
  .then(
    () => {
      post({ version: protocolVersion, type: "ready" })
      void catalog.refresh().then((updated) => {
        if (updated) publish("catalog.updated", {})
      })
    },
    (error) =>
      post({
        version: protocolVersion,
        type: "fatal",
        message: error instanceof Error ? error.message : String(error),
      }),
  )

function acquireRuntimeLock() {
  if (!navigator.locks) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const lifetime = new Promise<void>((release) => {
      releaseRuntimeLock = release
    })
    void navigator.locks
      .request("opencode-browser-runtime", { ifAvailable: true }, async (lock) => {
        if (!lock) {
          reject(new Error("OpenCode Browser is already open in another tab for this origin"))
          return
        }
        resolve()
        await lifetime
      })
      .catch(reject)
  })
}
