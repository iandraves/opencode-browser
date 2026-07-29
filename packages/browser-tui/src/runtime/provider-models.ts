import type { BrowserStandardProviderID } from "./catalog"

export type ProviderModelFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export class ProviderModelDiscoveryError extends Error {
  readonly name = "ProviderModelDiscoveryError"

  constructor(
    readonly providerID: BrowserStandardProviderID,
    message: string,
    readonly status?: number,
  ) {
    super(message)
  }
}

export async function discoverProviderModels(
  providerID: BrowserStandardProviderID,
  key: string,
  options: { signal?: AbortSignal; fetch?: ProviderModelFetch } = {},
) {
  const controller = new AbortController()
  const abort = () => controller.abort(options.signal?.reason)
  if (options.signal?.aborted) abort()
  else options.signal?.addEventListener("abort", abort, { once: true })
  const timeout = setTimeout(
    () => controller.abort(new DOMException("Model discovery timed out", "TimeoutError")),
    10_000,
  )

  try {
    const fetcher = options.fetch ?? fetch
    if (providerID === "openai") return await discoverOpenAI(key, controller.signal, fetcher)
    if (providerID === "anthropic") return await discoverAnthropic(key, controller.signal, fetcher)
    return await discoverGoogle(key, controller.signal, fetcher)
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason
    if (error instanceof ProviderModelDiscoveryError) throw error
    const detail = error instanceof Error ? error.message : String(error)
    if (controller.signal.aborted)
      throw new ProviderModelDiscoveryError(providerID, `${providerName(providerID)} model verification timed out`)
    throw new ProviderModelDiscoveryError(
      providerID,
      `${providerName(providerID)} did not return a browser-readable model list. Verify the API key and provider CORS policy.${detail ? ` The browser reported: "${detail.slice(0, 300)}".` : ""}`,
    )
  } finally {
    clearTimeout(timeout)
    options.signal?.removeEventListener("abort", abort)
  }
}

async function discoverOpenAI(key: string, signal: AbortSignal, fetcher: ProviderModelFetch) {
  const root = await requestModels(
    "openai",
    "https://api.openai.com/v1/models",
    { Authorization: `Bearer ${key}` },
    signal,
    fetcher,
  )
  return modelIDs("openai", root.data)
}

async function discoverAnthropic(key: string, signal: AbortSignal, fetcher: ProviderModelFetch) {
  const models = new Set<string>()
  const cursors = new Set<string>()
  const url = new URL("https://api.anthropic.com/v1/models")
  url.searchParams.set("limit", "1000")
  for (let page = 0; page < 8; page++) {
    const root = await requestModels(
      "anthropic",
      url,
      {
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      signal,
      fetcher,
    )
    modelIDs("anthropic", root.data).forEach((modelID) => models.add(modelID))
    if (models.size > 2048) throw invalidResponse("anthropic", "returned too many models")
    if (root.has_more === false) return [...models]
    if (root.has_more !== true || !shortString(root.last_id) || cursors.has(root.last_id))
      throw invalidResponse("anthropic", "returned invalid pagination metadata")
    cursors.add(root.last_id)
    url.searchParams.set("after_id", root.last_id)
  }
  throw invalidResponse("anthropic", "exceeded the model pagination limit")
}

async function discoverGoogle(key: string, signal: AbortSignal, fetcher: ProviderModelFetch) {
  const models = new Set<string>()
  const tokens = new Set<string>()
  const url = new URL("https://generativelanguage.googleapis.com/v1beta/models")
  url.searchParams.set("pageSize", "1000")
  for (let page = 0; page < 8; page++) {
    const root = await requestModels("google", url, { "x-goog-api-key": key }, signal, fetcher)
    const values = Array.isArray(root.models) && root.models.length <= 2048 ? root.models : undefined
    if (!values) throw invalidResponse("google", "returned an invalid models array")
    values.forEach((value) => {
      const model = record(value)
      if (!shortString(model?.name) || !model.name.startsWith("models/"))
        throw invalidResponse("google", "returned an invalid model ID")
      const methods = model.supportedGenerationMethods
      if (!Array.isArray(methods) || methods.length > 32 || !methods.every((method) => shortString(method)))
        throw invalidResponse("google", "returned invalid generation methods")
      if (methods.includes("generateContent")) models.add(model.name.slice("models/".length))
    })
    if (models.size > 2048) throw invalidResponse("google", "returned too many models")
    if (root.nextPageToken === undefined) return [...models]
    if (!shortString(root.nextPageToken) || tokens.has(root.nextPageToken))
      throw invalidResponse("google", "returned invalid pagination metadata")
    tokens.add(root.nextPageToken)
    url.searchParams.set("pageToken", root.nextPageToken)
  }
  throw invalidResponse("google", "exceeded the model pagination limit")
}

async function requestModels(
  providerID: BrowserStandardProviderID,
  url: string | URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  fetcher: ProviderModelFetch,
) {
  const response = await fetcher(url, {
    method: "GET",
    mode: "cors",
    headers: { Accept: "application/json", ...headers },
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal,
  })
  if (!response.ok) {
    const detail = await readBounded(response, 4096).catch(() => "")
    throw new ProviderModelDiscoveryError(
      providerID,
      `${providerName(providerID)} model verification failed (${response.status})${detail ? `: ${detail.replace(/\s+/g, " ").slice(0, 500)}` : ""}`,
      response.status,
    )
  }
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? ""
  if (!contentType.startsWith("application/json"))
    throw invalidResponse(providerID, `returned an unsupported content type: ${contentType || "missing"}`)
  const body = await readBounded(response, 2 * 1024 * 1024)
  const value = parse(body)
  const root = record(value)
  if (!root) throw invalidResponse(providerID, "returned invalid JSON")
  return root
}

function modelIDs(providerID: BrowserStandardProviderID, value: unknown) {
  if (!Array.isArray(value) || value.length > 2048)
    throw invalidResponse(providerID, "returned an invalid models array")
  return value.map((value) => {
    const model = record(value)
    if (!shortString(model?.id)) throw invalidResponse(providerID, "returned an invalid model ID")
    return model.id
  })
}

async function readBounded(response: Response, limit: number) {
  const length = Number(response.headers.get("content-length") ?? 0)
  if (Number.isFinite(length) && length > limit) {
    void response.body?.cancel().catch(() => undefined)
    throw new Error("Provider model response exceeded the browser limit")
  }
  if (!response.body) return ""
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let body = ""
  let total = 0
  let complete = false
  try {
    while (true) {
      const result = await reader.read()
      if (result.done) {
        complete = true
        body += decoder.decode()
        return body
      }
      total += result.value.byteLength
      if (total > limit) throw new Error("Provider model response exceeded the browser limit")
      body += decoder.decode(result.value, { stream: true })
    }
  } finally {
    if (!complete) void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

function invalidResponse(providerID: BrowserStandardProviderID, detail: string) {
  return new ProviderModelDiscoveryError(providerID, `${providerName(providerID)} ${detail}`)
}

function providerName(providerID: BrowserStandardProviderID) {
  if (providerID === "openai") return "OpenAI"
  if (providerID === "anthropic") return "Anthropic"
  return "Google Gemini"
}

function shortString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 2048 && !/[\u0000-\u001f\u007f]/.test(value)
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
