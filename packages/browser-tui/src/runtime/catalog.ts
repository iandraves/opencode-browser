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
type ReasoningOption =
  | { type: "effort"; values: string[] }
  | { type: "toggle" }
  | { type: "budget_tokens"; min?: number; max?: number }

type TrustedVariant = { id: string; body: Record<string, unknown> }

const effortOptions = (...values: string[]): ReasoningOption[] => [{ type: "effort", values }]
const budgetOptions = (min?: number, max?: number): ReasoningOption => ({
  type: "budget_tokens",
  ...(min === undefined ? {} : { min }),
  ...(max === undefined ? {} : { max }),
})

const snapshotReasoningOptions: Record<SnapshotProviderID, Record<string, ReasoningOption[]>> = {
  openai: {
    "gpt-5.2-pro": effortOptions("medium", "high", "xhigh"),
    "gpt-5.5-pro": effortOptions("medium", "high", "xhigh"),
    "gpt-5.3-codex-spark": effortOptions("none", "low", "medium", "high", "xhigh"),
    "gpt-5.4-pro": effortOptions("medium", "high", "xhigh"),
    "gpt-5.6-sol": effortOptions("none", "low", "medium", "high", "xhigh", "max"),
    "gpt-5.2-chat-latest": effortOptions("medium"),
    "gpt-5.5": effortOptions("none", "low", "medium", "high", "xhigh"),
    "gpt-5.4": effortOptions("none", "low", "medium", "high", "xhigh"),
    "gpt-5.4-nano": effortOptions("none", "low", "medium", "high", "xhigh"),
    "gpt-5.4-mini": effortOptions("none", "low", "medium", "high", "xhigh"),
    "o3-pro": effortOptions("low", "medium", "high"),
    "gpt-5.2": effortOptions("none", "low", "medium", "high", "xhigh"),
    o3: effortOptions("low", "medium", "high"),
    "gpt-5.6-luna": effortOptions("none", "low", "medium", "high", "xhigh", "max"),
    "gpt-5-pro": effortOptions("high"),
    "gpt-5.3-codex": effortOptions("none", "low", "medium", "high", "xhigh"),
    "gpt-5.6": effortOptions("none", "low", "medium", "high", "xhigh", "max"),
    "gpt-5.6-terra": effortOptions("none", "low", "medium", "high", "xhigh", "max"),
    "gpt-5": effortOptions("minimal", "low", "medium", "high"),
    "gpt-5-mini": effortOptions("minimal", "low", "medium", "high"),
    "gpt-5-nano": effortOptions("minimal", "low", "medium", "high"),
    "gpt-5.1": effortOptions("none", "low", "medium", "high"),
  },
  anthropic: {
    "claude-sonnet-4-6": [...effortOptions("low", "medium", "high", "max"), budgetOptions(1024)],
    "claude-opus-4-6": [...effortOptions("low", "medium", "high", "max"), budgetOptions(1024)],
    "claude-haiku-4-5": [budgetOptions(1024)],
    "claude-sonnet-4-5": [budgetOptions(1024)],
    "claude-sonnet-4-5-20250929": [budgetOptions(1024)],
    "claude-fable-5": effortOptions("low", "medium", "high", "xhigh", "max"),
    "claude-opus-4-8": effortOptions("low", "medium", "high", "xhigh", "max"),
    "claude-opus-4-7": effortOptions("low", "medium", "high", "xhigh", "max"),
    "claude-opus-5": effortOptions("low", "medium", "high", "xhigh", "max"),
    "claude-opus-4-5-20251101": [...effortOptions("low", "medium", "high"), budgetOptions(1024)],
    "claude-opus-4-5": [...effortOptions("low", "medium", "high"), budgetOptions(1024)],
    "claude-sonnet-5": [{ type: "toggle" }, ...effortOptions("low", "medium", "high", "xhigh", "max")],
    "claude-haiku-4-5-20251001": [budgetOptions(1024)],
  },
  google: {
    "gemini-flash-latest": effortOptions("minimal", "low", "medium", "high"),
    "gemini-2.5-flash": [{ type: "toggle" }, budgetOptions(0, 24_576)],
    "gemini-3.5-flash": effortOptions("minimal", "low", "medium", "high"),
    "gemini-3.5-flash-lite": effortOptions("minimal", "low", "medium", "high"),
    "gemini-3-flash-preview": effortOptions("minimal", "low", "medium", "high"),
    "gemma-4-26b-a4b-it": [{ type: "toggle" }],
    "gemini-3.1-pro-preview": effortOptions("low", "medium", "high"),
    "gemini-3.6-flash": effortOptions("minimal", "low", "medium", "high"),
    "gemini-2.5-pro": [budgetOptions(128, 32_768)],
    "gemini-3.1-flash-lite": effortOptions("minimal", "low", "medium", "high"),
    "gemma-4-31b-it": [{ type: "toggle" }],
    "gemini-2.5-flash-lite": [{ type: "toggle" }, budgetOptions(512, 24_576)],
    "gemini-flash-lite-latest": effortOptions("minimal", "low", "medium", "high"),
  },
}

export const browserProviderIDs = ["openai", "anthropic", "google", "openai-compatible"] as const
export type BrowserProviderID = (typeof browserProviderIDs)[number]

export const browserStandardProviderIDs = [
  "openai",
  "anthropic",
  "google",
] as const satisfies readonly SnapshotProviderID[]
export type BrowserStandardProviderID = (typeof browserStandardProviderIDs)[number]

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
  reasoningOptions?: ReasoningOption[]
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
    browserStandardProviderIDs.map((providerID) => [
      providerID,
      new Map(catalogSnapshot[providerID].map((value) => [value[0], fromSnapshot(providerID, value)])),
    ]),
  )
  private supported = new Map<SnapshotProviderID, Set<string>>(
    browserStandardProviderIDs.map((providerID) => [
      providerID,
      new Set(catalogSnapshot[providerID].map((value) => value[0])),
    ]),
  )
  private available = new Map<BrowserStandardProviderID, Set<string>>()

  models(providerID: BrowserProviderID, availability?: ReadonlySet<string>) {
    if (providerID === "openai-compatible") return []
    const available = availability ?? this.available.get(providerID)
    return [...(this.data.get(providerID)?.values() ?? [])]
      .filter((model) => !available || available.has(model.id))
      .toSorted(compareModels)
  }

  model(providerID: BrowserProviderID, modelID: string, availability?: ReadonlySet<string>) {
    if (providerID === "openai-compatible") return
    const available = availability ?? this.available.get(providerID)
    if (available && !available.has(modelID)) return
    return this.data.get(providerID)?.get(modelID)
  }

  availableModels(providerID: BrowserStandardProviderID) {
    const available = this.available.get(providerID)
    return available ? [...available] : undefined
  }

  setAvailableModels(providerID: BrowserStandardProviderID, modelIDs: Iterable<string> | undefined) {
    if (!modelIDs) {
      this.available.delete(providerID)
      return this.models(providerID).length
    }
    this.available.set(providerID, new Set([...modelIDs].filter(validID)))
    return this.models(providerID).length
  }

  variant(providerID: BrowserProviderID, modelID: string, variantID: string) {
    const model = this.model(providerID, modelID)
    if (!model) return
    return trustedVariants(providerID, model).find((variant) => variant.id === variantID)?.body
  }

  defaultModel(providerID: BrowserProviderID, preferred?: string, availability?: ReadonlySet<string>) {
    if (preferred && (providerID === "openai-compatible" || this.model(providerID, preferred, availability)))
      return preferred
    const configured = definitions[providerID].defaultModel
    if (configured && this.model(providerID, configured, availability)) return configured
    return this.models(providerID, availability)[0]?.id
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
    browserStandardProviderIDs.forEach((providerID) => {
      const provider = record(root[providerID])
      const models = record(provider?.models)
      if (!models || Object.keys(models).length > 256) return
      const current = this.data.get(providerID)
      Object.entries(models).forEach(([modelID, input]) => {
        if (!this.supported.get(providerID)?.has(modelID)) return
        const model = remoteModel(modelID, input)
        if (!model) return
        if (!browserCompatible(providerID, model)) {
          if (current?.delete(model.id)) accepted += 1
          return
        }
        current?.set(model.id, model)
        accepted += 1
      })
    })
    return accepted
  }

  async applyRemoteTransaction(value: unknown, commit: () => Promise<void>) {
    const previous = new Map(
      [...this.data].map(([providerID, models]) => [providerID, new Map(models)]),
    ) as typeof this.data
    const updated = this.applyRemote(value)
    if (updated === 0) return false
    try {
      await commit()
      return true
    } catch (error) {
      this.data = previous
      throw error
    }
  }

  async refresh(fetcher: CatalogFetch = fetch) {
    const value = await this.fetchRemote(fetcher)
    return value !== undefined && this.applyRemote(value) > 0
  }

  async fetchRemote(fetcher: CatalogFetch = fetch) {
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
        if (!response.ok) return
        if (!response.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return
        const length = Number(response.headers.get("content-length") ?? 0)
        if (Number.isFinite(length) && length > 5 * 1024 * 1024) return
        const body = await response.text()
        if (body.length > 5 * 1024 * 1024) return
        return parse(body)
      })
      .catch(() => undefined)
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

function fromSnapshot(providerID: SnapshotProviderID, value: SnapshotModel): BrowserCatalogModel {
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
    reasoningOptions: snapshotReasoningOptions[providerID][value[0]],
  }
}

function legacyModel(providerID: BrowserProviderID, model: BrowserCatalogModel, endpoint?: string): Model {
  const definition = definitions[providerID]
  const variants = trustedVariants(providerID, model)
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
    variants: Object.fromEntries(variants.map((variant) => [variant.id, variant.body])),
  }
}

function currentModel(providerID: BrowserProviderID, model: BrowserCatalogModel, endpoint?: string): ModelV2Info {
  const definition = definitions[providerID]
  const cost = model.cost
  const variants = trustedVariants(providerID, model)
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
    variants: variants.map((variant) => ({ id: variant.id, headers: {}, body: variant.body })),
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

function trustedVariants(providerID: BrowserProviderID, model: BrowserCatalogModel): TrustedVariant[] {
  if (!model.reasoning || providerID === "openai-compatible") return []
  const options = model.reasoningOptions
  if (!options?.length) return []
  const configured = options.find((option) => option.type === "effort")

  if (providerID === "openai") {
    const allowed = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"])
    const efforts = configured?.values.filter((effort) => allowed.has(effort))
    return (efforts ?? []).map((effort) => ({
      id: effort,
      body: { reasoning: { effort, summary: "auto" } },
    }))
  }

  if (providerID === "anthropic") {
    if (configured?.values.length) {
      const allowed = new Set(["low", "medium", "high", "xhigh", "max"])
      const efforts = configured?.values.filter((effort) => allowed.has(effort))
      if (anthropicOpus45(model.id)) {
        const budget = Math.max(1024, Math.min(16_000, Math.floor(Math.min(model.limit.output, 128_000) / 2)))
        return (efforts ?? []).map((effort) => ({
          id: effort,
          body: { thinking: { type: "enabled", budget_tokens: budget }, output_config: { effort } },
        }))
      }
      if (anthropicAdaptive(model.id))
        return (efforts ?? []).map((effort) => ({
          id: effort,
          body: {
            thinking: {
              type: "adaptive",
              ...(anthropicOmitsThinking(model.id) ? { display: "summarized" } : {}),
            },
            output_config: { effort },
          },
        }))
      return []
    }
    const budget = options.find((option) => option.type === "budget_tokens")
    return reasoningBudgets(model, budget).map((variant) => ({
      id: variant.id,
      body: { thinking: { type: "enabled", budget_tokens: variant.budget } },
    }))
  }

  if (configured?.values.length) {
    const allowed = new Set(["minimal", "low", "medium", "high"])
    return configured.values
      .filter((effort) => allowed.has(effort))
      .map((effort) => ({
        id: effort,
        body: {
          generationConfig: { thinkingConfig: { includeThoughts: true, thinkingLevel: effort.toUpperCase() } },
        },
      }))
  }
  const budget = options.find((option) => option.type === "budget_tokens")
  return reasoningBudgets(model, budget).map((variant) => ({
    id: variant.id,
    body: {
      generationConfig: { thinkingConfig: { includeThoughts: true, thinkingBudget: variant.budget } },
    },
  }))
}

function reasoningBudgets(model: BrowserCatalogModel, option: ReasoningOption | undefined) {
  if (option?.type !== "budget_tokens") return []
  const maximum = Math.min(option.max ?? 16_000, Math.floor(Math.min(model.limit.output, 128_000) / 2))
  const minimum = Math.max(0, option.min ?? 0)
  if (maximum < minimum) return []
  return [
    { id: "high", budget: Math.min(maximum, Math.max(minimum, Math.floor(maximum / 2))) },
    { id: "max", budget: maximum },
  ]
}

function anthropicAdaptive(modelID: string) {
  return anthropicVersionAtLeast(modelID, 6)
}

function anthropicOmitsThinking(modelID: string) {
  return anthropicVersionAtLeast(modelID, 7)
}

function anthropicVersionAtLeast(modelID: string, minimumMinor: number) {
  const version = /claude-(?:[a-z]+-)?(\d+)(?:[.-](\d{1,2}))?(?:[.@-]|$)/i.exec(modelID)
  if (!version) return false
  const major = Number(version[1])
  const minor = Number(version[2] ?? 0)
  return major > 4 || (major === 4 && minor >= minimumMinor)
}

function anthropicOpus45(modelID: string) {
  return /claude-opus-4[.-]5(?:[.@-]|$)/i.test(modelID)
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
  const reasoningOptions = remoteReasoningOptions(input.reasoning_options)
  if (input.reasoning_options !== undefined && reasoningOptions === undefined) return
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
    reasoningOptions,
  }
}

function remoteReasoningOptions(value: unknown): ReasoningOption[] | undefined {
  if (value === undefined) return
  if (!Array.isArray(value) || value.length > 8) return
  const efforts = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"])
  const parsed = value.flatMap<ReasoningOption>((value) => {
    const input = record(value)
    if (input?.type === "toggle") return [{ type: "toggle" }]
    if (input?.type === "effort") {
      if (!Array.isArray(input.values) || input.values.length > 16) return []
      const values = input.values.map((value) => (value === null ? "none" : value))
      if (!values.every((value): value is string => typeof value === "string" && efforts.has(value))) return []
      return [{ type: "effort", values: [...new Set(values)] }]
    }
    if (input?.type === "budget_tokens") {
      if (input.min !== undefined && !reasoningBudget(input.min)) return []
      if (input.max !== undefined && !reasoningBudget(input.max)) return []
      if (typeof input.min === "number" && typeof input.max === "number" && input.min > input.max) return []
      return [
        {
          type: "budget_tokens",
          min: input.min as number | undefined,
          max: input.max as number | undefined,
        },
      ]
    }
    return []
  })
  if (parsed.length !== value.length) return
  if (new Set(parsed.map((option) => option.type)).size !== parsed.length) return
  return parsed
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

function reasoningBudget(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100_000_000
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
