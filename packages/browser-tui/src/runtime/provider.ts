export type ProviderToolCall = {
  id: string
  name: string
  input: Record<string, unknown>
  metadata?: { thoughtSignature?: string }
}

export type ProviderReasoning = {
  text: string
  metadata?: { openai?: { itemID: string; encryptedContent?: string | null } }
}

export type ProviderMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls: ProviderToolCall[]; reasoning?: ProviderReasoning[] }
  | { role: "tool"; callID: string; name: string; content: string; error?: boolean }

export type ProviderTool = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export type ProviderFinishReason = "stop" | "length" | "tool-calls" | "content-filter" | "unknown"
export type ProviderEvent =
  | { type: "text"; delta: string }
  | { type: "tool-call"; call: ProviderToolCall }
  | { type: "reasoning"; reasoning: ProviderReasoning }
  | { type: "finish"; reason: ProviderFinishReason }
export type ProviderFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export type ProviderRequest = {
  providerID: string
  model: string
  reasoning?: boolean
  key: string
  endpoint?: string
  system: string
  messages: ProviderMessage[]
  tools: ProviderTool[]
  signal: AbortSignal
  fetch?: ProviderFetch
}

type ServerSentEvent = {
  event?: string
  data: string
}

export class ProviderTransportError extends Error {
  readonly code = "provider_transport"

  constructor(
    readonly providerID: string,
    readonly phase: "request" | "stream",
    readonly browserMessage: string,
  ) {
    const provider = providerName(providerID)
    const detail = browserMessage ? ` The browser reported: "${browserMessage.slice(0, 300)}".` : ""
    super(
      phase === "request"
        ? `${provider} did not return a browser-readable response. Its API may have rejected this origin or hidden an HTTP error behind CORS. Verify the API key and billing, or use a CORS-enabled compatible endpoint.${detail}`
        : `${provider}'s response stream was interrupted after it started. Check the browser network panel and retry only if the provider did not complete the request.${detail}`,
    )
    this.name = "ProviderTransportError"
  }
}

export class ProviderHTTPError extends Error {
  readonly code = "provider_http"
  readonly isRetryable: boolean

  constructor(
    readonly providerID: string,
    readonly status: number,
    readonly responseBody: string,
    readonly responseHeaders: Record<string, string>,
  ) {
    super(`Provider request failed (${status})${responseBody ? `: ${responseBody}` : ""}`)
    this.name = "ProviderHTTPError"
    this.isRetryable = status === 408 || status === 429 || status >= 500
  }
}

const endpoints = {
  openai: "https://api.openai.com/v1/responses",
  anthropic: "https://api.anthropic.com/v1/messages",
} as const

export async function* streamProvider(input: ProviderRequest): AsyncGenerator<ProviderEvent> {
  if (input.providerID === "openai") return yield* streamOpenAI(input)
  if (input.providerID === "anthropic") return yield* streamAnthropic(input)
  if (input.providerID === "google") return yield* streamGoogle(input)
  if (input.providerID === "openai-compatible") return yield* streamOpenAICompatible(input)
  throw new Error(`Unsupported browser provider: ${input.providerID}`)
}

async function* streamOpenAI(input: ProviderRequest): AsyncGenerator<ProviderEvent> {
  const response = await providerFetch(
    input.providerID,
    endpoints.openai,
    {
      Authorization: `Bearer ${input.key}`,
    },
    {
      model: input.model,
      instructions: input.system,
      input: openAIResponsesMessages(input.messages),
      tools: input.tools.length
        ? input.tools.map((tool) => ({
            type: "function",
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema,
            strict: false,
          }))
        : undefined,
      include: input.reasoning ? ["reasoning.encrypted_content"] : undefined,
      store: false,
      stream: true,
    },
    input.signal,
    input.fetch,
  )

  const calls = new Map<string, { id: string; name: string; input: string }>()
  const reasoning = new Map<string, { text: string; encryptedContent?: string | null }>()
  let hasToolCall = false
  for await (const event of serverSentEvents(response, input.providerID)) {
    if (event.data === "[DONE]") return
    const value = parseRecord(event.data)
    if (value?.type === "response.output_text.delta" && typeof value.delta === "string")
      yield { type: "text", delta: value.delta }
    if (value?.type === "response.refusal.delta" && typeof value.delta === "string")
      yield { type: "text", delta: value.delta }
    if (value?.type === "response.output_item.added") {
      const item = record(value.item)
      if (item?.type === "function_call" && typeof item.id === "string") {
        calls.set(item.id, {
          id: typeof item.call_id === "string" ? item.call_id : item.id,
          name: typeof item.name === "string" ? item.name : "",
          input: typeof item.arguments === "string" ? item.arguments : "",
        })
      }
      if (item?.type === "reasoning" && typeof item.id === "string")
        reasoning.set(item.id, {
          text: "",
          encryptedContent:
            typeof item.encrypted_content === "string" || item.encrypted_content === null
              ? item.encrypted_content
              : undefined,
        })
    }
    if (value?.type === "response.reasoning_summary_text.delta" && typeof value.item_id === "string") {
      const item = reasoning.get(value.item_id)
      if (item && typeof value.delta === "string") item.text += value.delta
    }
    if (value?.type === "response.function_call_arguments.delta" && typeof value.item_id === "string") {
      const call = calls.get(value.item_id)
      if (call && typeof value.delta === "string") call.input += value.delta
    }
    if (value?.type === "response.output_item.done") {
      const item = record(value.item)
      if (item?.type === "function_call" && typeof item.id === "string") {
        const call = calls.get(item.id) ?? {
          id: typeof item.call_id === "string" ? item.call_id : item.id,
          name: typeof item.name === "string" ? item.name : "",
          input: "",
        }
        if (typeof item.call_id === "string") call.id = item.call_id
        if (typeof item.name === "string") call.name = item.name
        if (typeof item.arguments === "string") call.input = item.arguments
        calls.delete(item.id)
        hasToolCall = true
        yield { type: "tool-call", call: toolCall(call) }
      }
      if (item?.type === "reasoning" && typeof item.id === "string") {
        const detail = reasoning.get(item.id) ?? { text: "" }
        if (typeof item.encrypted_content === "string" || item.encrypted_content === null)
          detail.encryptedContent = item.encrypted_content
        reasoning.delete(item.id)
        yield {
          type: "reasoning",
          reasoning: {
            text: detail.text,
            metadata: { openai: { itemID: item.id, encryptedContent: detail.encryptedContent } },
          },
        }
      }
    }
    if (value?.type === "error") throw new Error(providerError(value))
    if (value?.type === "response.failed")
      throw new Error(providerError(record(record(value.response)?.error) ?? record(value.response) ?? value))
    if (value?.type === "response.incomplete") {
      const reason = record(record(value.response)?.incomplete_details)?.reason
      yield {
        type: "finish",
        reason:
          reason === "max_output_tokens"
            ? "length"
            : reason === "content_filter"
              ? "content-filter"
              : hasToolCall
                ? "tool-calls"
                : "unknown",
      }
      return
    }
    if (value?.type === "response.completed") {
      yield { type: "finish", reason: hasToolCall ? "tool-calls" : "stop" }
      return
    }
  }
  throw new Error("OpenAI ended the response stream without a completion event")
}

async function* streamAnthropic(input: ProviderRequest): AsyncGenerator<ProviderEvent> {
  const response = await providerFetch(
    input.providerID,
    endpoints.anthropic,
    {
      "x-api-key": input.key,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    {
      model: input.model,
      system: input.system,
      messages: anthropicMessages(input.messages),
      tools: input.tools.length
        ? input.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input_schema: tool.inputSchema,
          }))
        : undefined,
      max_tokens: 8192,
      stream: true,
    },
    input.signal,
    input.fetch,
  )

  const calls = new Map<number, { id: string; name: string; input: string }>()
  let finished = false
  for await (const event of serverSentEvents(response, input.providerID)) {
    const value = parseRecord(event.data)
    const delta = record(value?.delta)
    if (value?.type === "content_block_delta" && delta?.type === "text_delta" && typeof delta.text === "string")
      yield { type: "text", delta: delta.text }
    if (value?.type === "content_block_start" && typeof value.index === "number") {
      const block = record(value.content_block)
      if (block?.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string")
        calls.set(value.index, { id: block.id, name: block.name, input: "" })
    }
    if (
      value?.type === "content_block_delta" &&
      typeof value.index === "number" &&
      delta?.type === "input_json_delta" &&
      typeof delta.partial_json === "string"
    ) {
      const call = calls.get(value.index)
      if (call) call.input += delta.partial_json
    }
    if (value?.type === "content_block_stop" && typeof value.index === "number") {
      const call = calls.get(value.index)
      if (call) {
        calls.delete(value.index)
        yield { type: "tool-call", call: toolCall(call) }
      }
    }
    if (value?.type === "error") throw new Error(providerError(value))
    if (value?.type === "message_delta") {
      const reason = delta?.stop_reason
      yield {
        type: "finish",
        reason:
          reason === "tool_use"
            ? "tool-calls"
            : reason === "max_tokens"
              ? "length"
              : reason === "refusal"
                ? "content-filter"
                : reason === "end_turn" || reason === "stop_sequence" || reason === "pause_turn"
                  ? "stop"
                  : "unknown",
      }
      finished = true
    }
  }
  if (!finished) throw new Error("Anthropic ended the response stream without a completion event")
}

async function* streamGoogle(input: ProviderRequest): AsyncGenerator<ProviderEvent> {
  const url = new URL(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(input.model)}:streamGenerateContent`,
  )
  url.searchParams.set("alt", "sse")
  const response = await providerFetch(
    input.providerID,
    url.href,
    { "x-goog-api-key": input.key },
    {
      systemInstruction: { parts: [{ text: input.system }] },
      contents: geminiMessages(input.messages),
      tools: input.tools.length
        ? [
            {
              functionDeclarations: input.tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                parameters: geminiSchema(tool.inputSchema),
              })),
            },
          ]
        : undefined,
      generationConfig: { maxOutputTokens: 8192 },
    },
    input.signal,
    input.fetch,
  )

  let callSequence = 0
  let finish: ProviderFinishReason | undefined
  for await (const event of serverSentEvents(response, input.providerID)) {
    const value = parseRecord(event.data)
    const candidates = Array.isArray(value?.candidates) ? value.candidates : []
    for (const candidate of candidates) {
      const candidateValue = record(candidate)
      const content = record(candidateValue?.content)
      const parts = Array.isArray(content?.parts) ? content.parts : []
      for (const part of parts) {
        const item = record(part)
        if (typeof item?.text === "string") yield { type: "text", delta: item.text }
        const functionCall = record(item?.functionCall)
        if (typeof functionCall?.name !== "string") continue
        const input = record(functionCall.args) ?? {}
        callSequence += 1
        yield {
          type: "tool-call",
          call: {
            id: typeof functionCall.id === "string" ? functionCall.id : `gemini_tool_${callSequence}`,
            name: functionCall.name,
            input,
            metadata:
              typeof item?.thoughtSignature === "string" ? { thoughtSignature: item.thoughtSignature } : undefined,
          },
        }
      }
      const reason = candidateValue?.finishReason
      if (reason === "STOP") finish = callSequence ? "tool-calls" : "stop"
      if (reason === "MAX_TOKENS") finish = "length"
      if (["IMAGE_SAFETY", "RECITATION", "SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"].includes(String(reason)))
        finish = "content-filter"
      if (reason === "MALFORMED_FUNCTION_CALL") throw new Error("Gemini returned a malformed function call")
    }
  }
  if (!finish) throw new Error("Google Gemini ended the response stream without a completion event")
  yield { type: "finish", reason: finish }
}

async function* streamOpenAICompatible(input: ProviderRequest): AsyncGenerator<ProviderEvent> {
  if (!input.endpoint) throw new Error("OpenAI-compatible endpoint is missing")
  const endpoint = validateCustomEndpoint(input.endpoint)
  const response = await providerFetch(
    input.providerID,
    endpoint,
    { Authorization: `Bearer ${input.key}` },
    {
      model: input.model,
      messages: [{ role: "system", content: input.system }, ...openAIChatMessages(input.messages)],
      tools: input.tools.length
        ? input.tools.map((tool) => ({
            type: "function",
            function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
          }))
        : undefined,
      stream: true,
    },
    input.signal,
    input.fetch,
  )

  const calls = new Map<number, { id: string; name: string; input: string }>()
  let finished = false
  for await (const event of serverSentEvents(response, input.providerID)) {
    if (event.data === "[DONE]") {
      if (!finished) throw new Error("The configured provider ended without a completion reason")
      return
    }
    const value = parseRecord(event.data)
    const choices = Array.isArray(value?.choices) ? value.choices : []
    for (const choice of choices) {
      const item = record(choice)
      const delta = record(item?.delta)
      if (typeof delta?.content === "string") yield { type: "text", delta: delta.content }
      const toolCalls = Array.isArray(delta?.tool_calls) ? delta.tool_calls : []
      toolCalls.forEach((value) => {
        const part = record(value)
        if (typeof part?.index !== "number") return
        const detail = record(part.function)
        const call = calls.get(part.index) ?? { id: `tool_${part.index}`, name: "", input: "" }
        if (typeof part.id === "string") call.id = part.id
        if (typeof detail?.name === "string") call.name += detail.name
        if (typeof detail?.arguments === "string") call.input += detail.arguments
        calls.set(part.index, call)
      })
      if (typeof item?.finish_reason === "string") {
        const hasToolCall = calls.size > 0
        for (const [index, call] of [...calls.entries()].toSorted(([left], [right]) => left - right)) {
          calls.delete(index)
          yield { type: "tool-call", call: toolCall(call) }
        }
        yield { type: "finish", reason: openAIChatFinish(item.finish_reason, hasToolCall) }
        finished = true
      }
    }
    if (value?.error) throw new Error(providerError(record(value.error) ?? value))
  }
  if (!finished) throw new Error("The configured provider ended the response stream without a completion event")
}

function openAIResponsesMessages(messages: ProviderMessage[]): Record<string, unknown>[] {
  return messages.flatMap<Record<string, unknown>>((message) => {
    if (message.role === "user") return [{ role: "user", content: message.content }]
    if (message.role === "tool")
      return [{ type: "function_call_output", call_id: message.callID, output: message.content }]
    return [
      ...(message.reasoning ?? []).flatMap((reasoning) => {
        const openai = reasoning.metadata?.openai
        if (!openai) return []
        return [
          {
            type: "reasoning",
            id: openai.itemID,
            summary: reasoning.text ? [{ type: "summary_text", text: reasoning.text }] : [],
            encrypted_content: openai.encryptedContent,
          },
        ]
      }),
      ...(message.content ? [{ role: "assistant", content: message.content }] : []),
      ...message.toolCalls.map((call) => ({
        type: "function_call",
        call_id: call.id,
        name: call.name,
        arguments: JSON.stringify(call.input),
      })),
    ]
  })
}

function openAIChatMessages(messages: ProviderMessage[]) {
  return messages.map((message) => {
    if (message.role === "user") return { role: "user", content: message.content }
    if (message.role === "tool") return { role: "tool", tool_call_id: message.callID, content: message.content }
    return {
      role: "assistant",
      content: message.content || null,
      tool_calls: message.toolCalls.length
        ? message.toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.input) },
          }))
        : undefined,
    }
  })
}

function anthropicMessages(messages: ProviderMessage[]) {
  const result: { role: "user" | "assistant"; content: Record<string, unknown>[] }[] = []
  messages.forEach((message) => {
    const role = message.role === "assistant" ? "assistant" : "user"
    const content =
      message.role === "user"
        ? [{ type: "text", text: message.content }]
        : message.role === "tool"
          ? [
              {
                type: "tool_result",
                tool_use_id: message.callID,
                content: message.content,
                is_error: message.error || undefined,
              },
            ]
          : [
              ...(message.content ? [{ type: "text", text: message.content }] : []),
              ...message.toolCalls.map((call) => ({
                type: "tool_use",
                id: call.id,
                name: call.name,
                input: call.input,
              })),
            ]
    const previous = result.at(-1)
    if (previous?.role === role) {
      previous.content.push(...content)
      return
    }
    result.push({ role, content })
  })
  return result
}

function geminiMessages(messages: ProviderMessage[]) {
  const result: { role: "user" | "model"; parts: Record<string, unknown>[] }[] = []
  messages.forEach((message) => {
    const role = message.role === "assistant" ? "model" : "user"
    const parts =
      message.role === "user"
        ? [{ text: message.content }]
        : message.role === "tool"
          ? [{ functionResponse: { name: message.name, response: { name: message.name, content: message.content } } }]
          : [
              ...(message.content ? [{ text: message.content }] : []),
              ...message.toolCalls.map((call) => ({
                functionCall: { name: call.name, args: call.input },
                ...(call.metadata?.thoughtSignature ? { thoughtSignature: call.metadata.thoughtSignature } : {}),
              })),
            ]
    const previous = result.at(-1)
    if (previous?.role === role) {
      previous.parts.push(...parts)
      return
    }
    result.push({ role, parts })
  })
  return result
}

function toolCall(value: { id: string; name: string; input: string }): ProviderToolCall {
  if (!value.name) throw new Error("Provider returned a tool call without a name")
  const parsed = value.input.trim() ? parseRecord(value.input) : {}
  if (!parsed) throw new Error(`Provider returned invalid input for tool ${value.name}`)
  return { id: value.id, name: value.name, input: parsed }
}

function openAIChatFinish(value: string, hasToolCall: boolean): ProviderFinishReason {
  if (value === "tool_calls" || value === "function_call" || hasToolCall) return "tool-calls"
  if (value === "stop") return "stop"
  if (value === "length") return "length"
  if (value === "content_filter") return "content-filter"
  return "unknown"
}

function geminiSchema(value: Record<string, unknown>): Record<string, unknown> {
  const properties = record(value.properties)
  return Object.fromEntries(
    [
      ["description", value.description],
      ["required", value.required],
      ["format", value.format],
      ["type", value.type],
      ["enum", value.enum],
      [
        "properties",
        properties
          ? Object.fromEntries(
              Object.entries(properties).map(([name, schema]) => [name, geminiSchema(record(schema) ?? {})]),
            )
          : undefined,
      ],
      ["items", value.items === undefined ? undefined : geminiSchema(record(value.items) ?? {})],
      ["minLength", value.minLength],
    ].filter((entry) => entry[1] !== undefined),
  )
}

async function providerFetch(
  providerID: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
  fetcher: ProviderFetch = fetch,
) {
  const response = await fetcher(url, {
    method: "POST",
    mode: "cors",
    headers: {
      Accept: "text/event-stream",
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal,
  }).catch((error) => {
    if (signal.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error
    throw new ProviderTransportError(providerID, "request", error instanceof Error ? error.message : String(error))
  })
  if (response.ok) {
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? ""
    if (!contentType.startsWith("text/event-stream"))
      throw new Error(`Provider returned an unsupported content type: ${contentType || "missing"}`)
    return response
  }
  const detail = (await response.text().catch(() => "")).slice(0, 4096)
  throw new ProviderHTTPError(providerID, response.status, detail, Object.fromEntries(response.headers.entries()))
}

async function* serverSentEvents(response: Response, providerID: string): AsyncGenerator<ServerSentEvent> {
  if (!response.body) throw new Error("Provider response did not include a stream")
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""

  try {
    while (true) {
      const result = await reader.read().catch((error) => {
        throw new ProviderTransportError(providerID, "stream", error instanceof Error ? error.message : String(error))
      })
      buffer += decoder.decode(result.value, { stream: !result.done })
      if (buffer.length > 2 * 1024 * 1024) throw new Error("Provider event exceeded the 2 MiB browser limit")

      while (true) {
        const boundary = blankLine(buffer)
        if (!boundary) break
        const block = buffer.slice(0, boundary.index)
        buffer = buffer.slice(boundary.index + boundary.length)
        const event = parseEvent(block)
        if (event) yield event
      }
      if (result.done) break
    }
    const event = parseEvent(buffer)
    if (event) yield event
  } finally {
    reader.releaseLock()
  }
}

function blankLine(value: string) {
  const match = /\r\n\r\n|\n\n|\r\r/.exec(value)
  if (!match || match.index === undefined) return
  return { index: match.index, length: match[0].length }
}

function parseEvent(value: string): ServerSentEvent | undefined {
  let event: string | undefined
  const data: string[] = []
  for (const line of value.split(/\r\n|\n|\r/)) {
    if (!line || line.startsWith(":")) continue
    const index = line.indexOf(":")
    const field = index === -1 ? line : line.slice(0, index)
    const content = index === -1 ? "" : line.slice(index + 1).replace(/^ /, "")
    if (field === "event") event = content
    if (field === "data") data.push(content)
  }
  if (data.length === 0) return
  return { event, data: data.join("\n") }
}

export function validateCustomEndpoint(value: string) {
  const url = new URL(value)
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1"
  if (url.protocol !== "https:" && !(local && url.protocol === "http:"))
    throw new Error("Custom provider endpoints must use HTTPS (HTTP is allowed only for localhost)")
  if (url.username || url.password) throw new Error("Custom provider endpoints cannot contain credentials")
  if (url.hash) throw new Error("Custom provider endpoints cannot contain a URL fragment")
  return url.href
}

function parseRecord(value: string) {
  try {
    return record(JSON.parse(value))
  } catch {
    throw new Error("Provider returned an invalid streaming event")
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return
  return value as Record<string, unknown>
}

function providerError(value: Record<string, unknown>) {
  const error = record(value.error)
  if (typeof error?.message === "string") return error.message
  if (typeof value.message === "string") return value.message
  return "Provider returned an error"
}

function providerName(providerID: string) {
  if (providerID === "openai") return "OpenAI"
  if (providerID === "anthropic") return "Anthropic"
  if (providerID === "google") return "Google Gemini"
  if (providerID === "openai-compatible") return "The configured provider"
  return providerID
}
