import type {
  IntegrationInfo,
  Model,
  ModelV2Info,
  Provider,
  ProviderAuthMethod,
  ProviderV2Info,
} from "@opencode-ai/sdk/v2/client"
import { catalogSnapshot, type SnapshotModel, type SnapshotProviderID } from "./catalog.snapshot"

const modalities = ["text", "audio", "image", "video", "pdf"] as const
type Modality = (typeof modalities)[number]

export const browserProviderIDs = ["openai", "anthropic", "google", "openai-compatible"] as const
export type BrowserProviderID = (typeof browserProviderIDs)[number]

const standardProviderIDs = ["openai", "anthropic", "google"] as const satisfies readonly SnapshotProviderID[]

type Cost = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  tiers: { input: number; output: number; cacheRead: number; cacheWrite: number; size: number }[]
  overage?: { input: number; output: number; cacheRead: number; cacheWrite: number }
}

export type BrowserCatalogModel = {
  id: string
  name: string
  family?: string
  releaseDate: string
  attachment: boolean
  reasoning: boolean
  temperature: boolean
  tools: boolean
  input: Modality[]
  output: Modality[]
  cost?: Cost
  limit: { context: number; input?: number; output: number }
  status: "alpha" | "beta" | "deprecated" | "active"
  interleaved: boolean | { field: "reasoning" | "reasoning_content" | "reasoning_details" }
}

type ProviderDefinition = {
  id: BrowserProviderID
  name: string
  endpoint?: string
  adapter: string
  npm: string
  defaultModel?: string
}

const definitions: Record<BrowserProviderID, ProviderDefinition> = {
  openai: {
    id: "openai",
    name: "OpenAI",
    endpoint: "https://api.openai.com/v1/responses",
    adapter: "openai-responses",
    npm: "@opencode-ai/browser-openai",
    defaultModel: "gpt-5.6",
  },
  anthropic: {
    id: "anthropic",
    name: "Anthropic",
    endpoint: "https://api.anthropic.com/v1/messages",
    adapter: "anthropic-messages",
    npm: "@opencode-ai/browser-anthropic",
    defaultModel: "claude-sonnet-5",
  },
  google: {
    id: "google",
    name: "Google Gemini",
    endpoint: "https://generativelanguage.googleapis.com/v1beta",
    adapter: "google-generate-content",
    npm: "@opencode-ai/browser-google",
    defaultModel: "gemini-3.6-flash",
  },
  "openai-compatible": {
    id: "openai-compatible",
    name: "OpenAI-compatible",
    adapter: "openai-chat-completions",
    npm: "@opencode-ai/browser-openai-compatible",
  },
}

export type CustomCatalogModel = { id: string; endpoint: string }
export type CatalogFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export class BrowserCatalog {
  private data = new Map<SnapshotProviderID, Map<string, BrowserCatalogModel>>(
    standardProviderIDs.map((providerID) => [
      providerID,
      new Map(catalogSnapshot[providerID].map((value) => [value[0], fromSnapshot(value)])),
    ]),
  )

  models(providerID: BrowserProviderID) {
    if (providerID === "openai-compatible") return []
    return [...(this.data.get(providerID)?.values() ?? [])].toSorted(compareModels)
  }

  model(providerID: BrowserProviderID, modelID: string) {
    if (providerID === "openai-compatible") return
    return this.data.get(providerID)?.get(modelID)
  }

  defaultModel(providerID: BrowserProviderID, preferred?: string) {
    if (preferred && (providerID === "openai-compatible" || this.model(providerID, preferred))) return preferred
    const configured = definitions[providerID].defaultModel
    if (configured && this.model(providerID, configured)) return configured
    return this.models(providerID)[0]?.id
  }

  legacyProvider(providerID: BrowserProviderID, custom?: CustomCatalogModel): Provider {
    const models =
      providerID === "openai-compatible" ? (custom ? [customBrowserModel(custom.id)] : []) : this.models(providerID)
    return {
      id: providerID,
      name: definitions[providerID].name,
      source: "custom",
      env: [],
      options: {},
      models: Object.fromEntries(models.map((model) => [model.id, legacyModel(providerID, model, custom?.endpoint)])),
    }
  }

  currentProvider(providerID: BrowserProviderID, endpoint?: string): ProviderV2Info {
    const definition = definitions[providerID]
    return {
      id: providerID,
      integrationID: providerID,
      name: definition.name,
      api: {
        type: "native",
        url: providerID === "openai-compatible" ? endpoint : definition.endpoint,
        settings: { adapter: definition.adapter },
      },
      request: { headers: {}, body: {} },
    }
  }

  currentModels(providerID: BrowserProviderID, custom?: CustomCatalogModel): ModelV2Info[] {
    const models =
      providerID === "openai-compatible" ? (custom ? [customBrowserModel(custom.id)] : []) : this.models(providerID)
    return models.map((model) => currentModel(providerID, model, custom?.endpoint))
  }

  integration(providerID: BrowserProviderID, connected: boolean): IntegrationInfo {
    return {
      id: providerID,
      name: definitions[providerID].name,
      methods: [{ type: "key", label: "API key" }],
      connections: connected ? [{ type: "credential", id: `browser-${providerID}`, label: "Browser API key" }] : [],
    }
  }

  applyRemote(value: unknown) {
    const root = record(value)
    if (!root) return 0
    let accepted = 0
    standardProviderIDs.forEach((providerID) => {
      const provider = record(root[providerID])
      const models = record(provider?.models)
      if (!models || Object.keys(models).length > 256) return
      const updates = Object.entries(models).flatMap(([modelID, input]) => {
        const model = remoteModel(modelID, input)
        if (!model || !browserCompatible(providerID, model)) return []
        return [model]
      })
      if (!updates.length) return
      const current = this.data.get(providerID)
      updates.forEach((model) => current?.set(model.id, model))
      accepted += updates.length
    })
    return accepted
  }

  async refresh(fetcher: CatalogFetch = fetch) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 5_000)
    return fetcher("https://models.dev/api.json", {
      headers: { Accept: "application/json" },
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return false
        if (!response.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return false
        const length = Number(response.headers.get("content-length") ?? 0)
        if (Number.isFinite(length) && length > 5 * 1024 * 1024) return false
        const body = await response.text()
        if (body.length > 5 * 1024 * 1024) return false
        const value = parse(body)
        return value !== undefined && this.applyRemote(value) > 0
      })
      .catch(() => false)
      .finally(() => clearTimeout(timeout))
  }
}

export function providerAuthMethods(): Record<BrowserProviderID, ProviderAuthMethod[]> {
  const direct = [{ type: "api" as const, label: "Direct browser API key" }]
  return {
    openai: direct,
    anthropic: direct,
    google: direct,
    "openai-compatible": [
      {
        type: "api",
        label: "HTTPS Chat Completions endpoint",
        prompts: [
          {
            type: "text",
            key: "endpoint",
            message: "Chat Completions URL",
            placeholder: "https://example.com/v1/chat/completions",
          },
          { type: "text", key: "model", message: "Model ID", placeholder: "Provider model ID" },
        ],
      },
    ],
  }
}

export function isBrowserProviderID(value: string): value is BrowserProviderID {
  return browserProviderIDs.includes(value as BrowserProviderID)
}

function fromSnapshot(value: SnapshotModel): BrowserCatalogModel {
  const cost = value[10]
  return {
    id: value[0],
    name: value[1],
    family: value[2] ?? undefined,
    releaseDate: value[3],
    attachment: value[4],
    reasoning: value[5],
    temperature: value[6],
    tools: true,
    input: value[7] as Modality[],
    output: value[8] as Modality[],
    limit: { context: value[9][0], input: value[9][1] ?? undefined, output: value[9][2] },
    cost: cost
      ? {
          input: cost[0],
          output: cost[1],
          cacheRead: cost[2],
          cacheWrite: cost[3],
          tiers: cost[4].map((tier) => ({
            input: tier.input,
            output: tier.output,
            cacheRead: tier.cache_read ?? 0,
            cacheWrite: tier.cache_write ?? 0,
            size: tier.tier.size,
          })),
          overage: cost[5]
            ? {
                input: cost[5].input,
                output: cost[5].output,
                cacheRead: cost[5].cache_read ?? 0,
                cacheWrite: cost[5].cache_write ?? 0,
              }
            : undefined,
        }
      : undefined,
    status: value[11],
    interleaved: value[12],
  }
}

function legacyModel(providerID: BrowserProviderID, model: BrowserCatalogModel, endpoint?: string): Model {
  const definition = definitions[providerID]
  return {
    id: model.id,
    providerID,
    api: { id: model.id, url: endpoint ?? definition.endpoint ?? "", npm: definition.npm },
    name: model.name,
    family: model.family,
    capabilities: {
      temperature: model.temperature,
      reasoning: model.reasoning,
      attachment: model.attachment,
      toolcall: model.tools,
      input: modalityFlags(model.input),
      output: modalityFlags(model.output),
      interleaved: model.interleaved,
    },
    cost: {
      input: model.cost?.input ?? 0,
      output: model.cost?.output ?? 0,
      cache: { read: model.cost?.cacheRead ?? 0, write: model.cost?.cacheWrite ?? 0 },
      tiers: model.cost?.tiers.map((tier) => ({
        input: tier.input,
        output: tier.output,
        cache: { read: tier.cacheRead, write: tier.cacheWrite },
        tier: { type: "context", size: tier.size },
      })),
      experimentalOver200K: model.cost?.overage
        ? {
            input: model.cost.overage.input,
            output: model.cost.overage.output,
            cache: { read: model.cost.overage.cacheRead, write: model.cost.overage.cacheWrite },
          }
        : undefined,
    },
    limit: model.limit,
    status: model.status,
    options: {},
    headers: {},
    release_date: model.releaseDate,
    variants: {},
  }
}

function currentModel(providerID: BrowserProviderID, model: BrowserCatalogModel, endpoint?: string): ModelV2Info {
  const definition = definitions[providerID]
  const cost = model.cost
  return {
    id: model.id,
    providerID,
    family: model.family,
    name: model.name,
    api: {
      id: model.id,
      type: "native",
      url: endpoint ?? definition.endpoint,
      settings: { adapter: definition.adapter },
    },
    capabilities: { tools: model.tools, input: model.input, output: model.output },
    request: { headers: {}, body: {} },
    variants: [],
    time: { released: Date.parse(model.releaseDate) || 0 },
    cost: [
      {
        input: cost?.input ?? 0,
        output: cost?.output ?? 0,
        cache: { read: cost?.cacheRead ?? 0, write: cost?.cacheWrite ?? 0 },
      },
      ...(cost?.tiers.map((tier) => ({
        tier: { type: "context" as const, size: tier.size },
        input: tier.input,
        output: tier.output,
        cache: { read: tier.cacheRead, write: tier.cacheWrite },
      })) ?? []),
      ...(cost?.overage
        ? [
            {
              tier: { type: "context" as const, size: 200_000 },
              input: cost.overage.input,
              output: cost.overage.output,
              cache: { read: cost.overage.cacheRead, write: cost.overage.cacheWrite },
            },
          ]
        : []),
    ],
    status: model.status,
    enabled: true,
    limit: model.limit,
  }
}

function customBrowserModel(modelID: string): BrowserCatalogModel {
  return {
    id: modelID,
    name: modelID,
    releaseDate: "1970-01-01",
    attachment: false,
    reasoning: false,
    temperature: true,
    tools: true,
    input: ["text"],
    output: ["text"],
    limit: { context: 128_000, output: 8_192 },
    status: "active",
    interleaved: false,
  }
}

function remoteModel(modelID: string, value: unknown): BrowserCatalogModel | undefined {
  const input = record(value)
  if (!input || input.id !== modelID || !validID(modelID)) return
  if (!shortString(input.name) || !date(input.release_date)) return
  if (typeof input.attachment !== "boolean") return
  if (typeof input.reasoning !== "boolean") return
  if (typeof input.temperature !== "boolean") return
  if (typeof input.tool_call !== "boolean") return
  const modelModalities = record(input.modalities)
  const modelInput = modalityList(modelModalities?.input)
  const modelOutput = modalityList(modelModalities?.output)
  if (!modelInput || !modelOutput) return
  const limit = record(input.limit)
  if (!positiveInteger(limit?.context) || !positiveInteger(limit?.output)) return
  if (limit?.input !== undefined && !positiveInteger(limit.input)) return
  const status = input.status === undefined ? "active" : input.status
  if (!(["alpha", "beta", "deprecated", "active"] as unknown[]).includes(status)) return
  const family = input.family === undefined ? undefined : shortString(input.family) ? input.family : undefined
  if (input.family !== undefined && !family) return
  const cost = remoteCost(input.cost)
  if (input.cost !== undefined && !cost) return
  const interleaved = remoteInterleaved(input.interleaved)
  if (input.interleaved !== undefined && interleaved === undefined) return
  return {
    id: modelID,
    name: input.name,
    family,
    releaseDate: input.release_date,
    attachment: input.attachment,
    reasoning: input.reasoning,
    temperature: input.temperature,
    tools: input.tool_call,
    input: modelInput,
    output: modelOutput,
    cost,
    limit: { context: limit.context, input: limit.input as number | undefined, output: limit.output },
    status: status as BrowserCatalogModel["status"],
    interleaved: interleaved ?? false,
  }
}

function remoteCost(value: unknown): Cost | undefined {
  if (value === undefined) return
  const input = record(value)
  if (!input || !money(input.input) || !money(input.output)) return
  if (input.cache_read !== undefined && !money(input.cache_read)) return
  if (input.cache_write !== undefined && !money(input.cache_write)) return
  const tiers = input.tiers === undefined ? [] : Array.isArray(input.tiers) ? input.tiers : undefined
  if (!tiers || tiers.length > 16) return
  const parsedTiers = tiers.flatMap((value) => {
    const tier = record(value)
    const threshold = record(tier?.tier)
    if (!tier || !money(tier.input) || !money(tier.output)) return []
    if (tier.cache_read !== undefined && !money(tier.cache_read)) return []
    if (tier.cache_write !== undefined && !money(tier.cache_write)) return []
    if (threshold?.type !== "context" || !positiveInteger(threshold.size)) return []
    return [
      {
        input: tier.input,
        output: tier.output,
        cacheRead: typeof tier.cache_read === "number" ? tier.cache_read : 0,
        cacheWrite: typeof tier.cache_write === "number" ? tier.cache_write : 0,
        size: threshold.size,
      },
    ]
  })
  if (parsedTiers.length !== tiers.length) return
  const overage = input.context_over_200k === undefined ? undefined : record(input.context_over_200k)
  if (input.context_over_200k !== undefined && !overage) return
  if (overage && (!money(overage.input) || !money(overage.output))) return
  if (overage?.cache_read !== undefined && !money(overage.cache_read)) return
  if (overage?.cache_write !== undefined && !money(overage.cache_write)) return
  return {
    input: input.input,
    output: input.output,
    cacheRead: typeof input.cache_read === "number" ? input.cache_read : 0,
    cacheWrite: typeof input.cache_write === "number" ? input.cache_write : 0,
    tiers: parsedTiers,
    overage: overage
      ? {
          input: overage.input as number,
          output: overage.output as number,
          cacheRead: typeof overage.cache_read === "number" ? overage.cache_read : 0,
          cacheWrite: typeof overage.cache_write === "number" ? overage.cache_write : 0,
        }
      : undefined,
  }
}

function remoteInterleaved(value: unknown): BrowserCatalogModel["interleaved"] | undefined {
  if (value === undefined) return false
  if (value === true) return true
  const input = record(value)
  if (!input || !["reasoning", "reasoning_content", "reasoning_details"].includes(String(input.field))) return
  return { field: input.field as "reasoning" | "reasoning_content" | "reasoning_details" }
}

function browserCompatible(providerID: SnapshotProviderID, model: BrowserCatalogModel) {
  if (model.status === "deprecated" || !model.tools || !model.input.includes("text") || !model.output.includes("text"))
    return false
  const unsupported =
    providerID === "openai"
      ? /realtime|audio|search|image|transcribe|tts|embedding|moderation/i
      : providerID === "google"
        ? /image|live|computer-use|deep-research|robotics|customtools/i
        : undefined
  return !unsupported?.test(model.id)
}

function modalityList(value: unknown): Modality[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > modalities.length) return
  if (!value.every((item) => typeof item === "string" && modalities.includes(item as Modality))) return
  return [...new Set(value)] as Modality[]
}

function modalityFlags(values: Modality[]) {
  return {
    text: values.includes("text"),
    audio: values.includes("audio"),
    image: values.includes("image"),
    video: values.includes("video"),
    pdf: values.includes("pdf"),
  }
}

function compareModels(left: BrowserCatalogModel, right: BrowserCatalogModel) {
  return right.releaseDate.localeCompare(left.releaseDate) || left.id.localeCompare(right.id)
}

function validID(value: string) {
  return value.length <= 200 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value)
}

function shortString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200
}

function date(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 100_000_000
}

function money(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1_000_000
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
