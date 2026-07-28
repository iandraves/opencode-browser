export type ProviderToolCall = {
  id: string
  name: string
  input: Record<string, unknown>
  metadata?: { thoughtSignature?: string }
}

export type ProviderReasoningMetadata = {
  openai?: { itemID: string; encryptedContent?: string | null }
  anthropic?: { signature?: string; redactedData?: string }
  google?: { thoughtSignature: string }
  openaiCompatible?: {
    field: "reasoning" | "reasoning_content" | "reasoning_details"
    reasoningDetails?: unknown[]
  }
}

export type ProviderReasoning = {
  text: string
  metadata?: ProviderReasoningMetadata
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
  | { type: "reasoning-start"; id: string; metadata?: ProviderReasoningMetadata }
  | { type: "reasoning-delta"; id: string; delta: string }
  | { type: "reasoning-end"; id: string; metadata?: ProviderReasoningMetadata }
  | { type: "finish"; reason: ProviderFinishReason }
export type ProviderFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export type ProviderRequest = {
  providerID: string
  model: string
  outputLimit?: number
  reasoning?: boolean
  variant?: Record<string, unknown>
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

const maxProviderResponseBytes = 16 * 1024 * 1024

class ProviderReasoningLifecycle {
  private active = new Map<string, ProviderReasoningMetadata | undefined>()

  has(id: string) {
    return this.active.has(id)
  }

  start(id: string, metadata?: ProviderReasoningMetadata): ProviderEvent[] {
    if (this.active.has(id)) {
      this.update(id, metadata)
      return []
    }
    this.active.set(id, metadata)
    return [{ type: "reasoning-start", id, ...(metadata ? { metadata } : {}) }]
  }

  delta(id: string, delta: string, metadata?: ProviderReasoningMetadata): ProviderEvent[] {
    const events = this.start(id, metadata)
    if (delta) events.push({ type: "reasoning-delta", id, delta })
    return events
  }

  update(id: string, metadata?: ProviderReasoningMetadata) {
    if (!this.active.has(id) || !metadata) return
    this.active.set(id, mergeReasoningMetadata(this.active.get(id), metadata))
  }

  end(id: string, metadata?: ProviderReasoningMetadata): ProviderEvent[] {
    if (!this.active.has(id)) return []
    const merged = mergeReasoningMetadata(this.active.get(id), metadata)
    this.active.delete(id)
    return [{ type: "reasoning-end", id, ...(merged ? { metadata: merged } : {}) }]
  }

  endAll(except?: string): ProviderEvent[] {
    return [...this.active.keys()].flatMap((id) => (id === except ? [] : this.end(id)))
  }
}

function mergeReasoningMetadata(
  current: ProviderReasoningMetadata | undefined,
  next: ProviderReasoningMetadata | undefined,
): ProviderReasoningMetadata | undefined {
  if (!next) return current
  return {
    ...current,
    ...next,
    ...(next.openai ? { openai: { ...current?.openai, ...next.openai } } : {}),
    ...(next.anthropic ? { anthropic: { ...current?.anthropic, ...next.anthropic } } : {}),
    ...(next.google ? { google: { ...current?.google, ...next.google } } : {}),
    ...(next.openaiCompatible
      ? { openaiCompatible: { ...current?.openaiCompatible, ...next.openaiCompatible } }
      : {}),
  }
}

export async function* streamProvider(input: ProviderRequest): AsyncGenerator<ProviderEvent> {
  if (input.providerID === "openai") return yield* streamOpenAI(input)
  if (input.providerID === "anthropic") return yield* streamAnthropic(input)
  if (input.providerID === "google") return yield* streamGoogle(input)
  if (input.providerID === "openai-compatible") return yield* streamOpenAICompatible(input)
  throw new Error(`Unsupported browser provider: ${input.providerID}`)
}

async function* streamOpenAI(input: ProviderRequest): AsyncGenerator<ProviderEvent> {
  const variant = openAIReasoningVariant(input.variant)
  const reasoningEnabled = Boolean(input.reasoning || variant)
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
      include: reasoningEnabled ? ["reasoning.encrypted_content"] : undefined,
      reasoning: reasoningEnabled ? { ...variant, summary: "auto" } : undefined,
      store: false,
      stream: true,
    },
    input.signal,
    input.fetch,
  )

  const calls = new Map<string, { id: string; name: string; input: string }>()
  const completedCalls: ProviderToolCall[] = []
  const reasoning = new Map<string, { started: boolean; streamed: boolean; encryptedContent?: string | null }>()
  const lifecycle = new ProviderReasoningLifecycle()
  for await (const event of serverSentEvents(response, input.providerID)) {
    if (event.data === "[DONE]") {
      for (const output of lifecycle.endAll()) yield output
      calls.clear()
      completedCalls.length = 0
      throw new Error("OpenAI ended the response stream without a completion event")
    }
    const value = parseRecord(event.data)
    if (value?.type === "response.output_text.delta" && typeof value.delta === "string" && value.delta) {
      for (const output of lifecycle.endAll()) yield output
      yield { type: "text", delta: value.delta }
    }
    if (value?.type === "response.refusal.delta" && typeof value.delta === "string" && value.delta) {
      for (const output of lifecycle.endAll()) yield output
      yield { type: "text", delta: value.delta }
    }
    if (value?.type === "response.output_item.added") {
      const item = record(value.item)
      if (item?.type === "function_call" && typeof item.id === "string") {
        for (const output of lifecycle.endAll()) yield output
        calls.set(item.id, {
          id: typeof item.call_id === "string" ? item.call_id : item.id,
          name: typeof item.name === "string" ? item.name : "",
          input: typeof item.arguments === "string" ? item.arguments : "",
        })
      }
      if (item?.type === "reasoning" && typeof item.id === "string") {
        const detail = reasoning.get(item.id) ?? { started: false, streamed: false }
        if (typeof item.encrypted_content === "string" || item.encrypted_content === null)
          detail.encryptedContent = item.encrypted_content
        reasoning.set(item.id, detail)
        for (const output of lifecycle.endAll(item.id)) yield output
        for (const output of lifecycle.start(item.id, openAIReasoningMetadata(item.id, detail.encryptedContent)))
          yield output
        detail.started = true
      }
    }
    if (
      [
        "response.reasoning_text.delta",
        "response.reasoning_summary.delta",
        "response.reasoning_summary_text.delta",
      ].includes(String(value?.type)) &&
      typeof value?.delta === "string" &&
      value.delta
    ) {
      const itemID =
        typeof value.item_id === "string" ? value.item_id : (reasoning.keys().next().value ?? "openai-reasoning-0")
      const detail = reasoning.get(itemID) ?? { started: false, streamed: false }
      detail.started = true
      detail.streamed = true
      reasoning.set(itemID, detail)
      for (const output of lifecycle.delta(itemID, value.delta, openAIReasoningMetadata(itemID, detail.encryptedContent)))
        yield output
    }
    if (
      [
        "response.reasoning_text.done",
        "response.reasoning_summary.done",
        "response.reasoning_summary_text.done",
      ].includes(String(value?.type)) &&
      typeof value?.text === "string" &&
      value.text
    ) {
      const itemID =
        typeof value.item_id === "string" ? value.item_id : (reasoning.keys().next().value ?? "openai-reasoning-0")
      const detail = reasoning.get(itemID) ?? { started: false, streamed: false }
      if (!detail.streamed) {
        detail.streamed = true
        for (const output of lifecycle.delta(itemID, value.text, openAIReasoningMetadata(itemID, detail.encryptedContent)))
          yield output
      }
      reasoning.set(itemID, detail)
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
        for (const output of lifecycle.endAll()) yield output
        completedCalls.push(toolCall(call))
      }
      if (item?.type === "reasoning" && typeof item.id === "string") {
        const detail = reasoning.get(item.id) ?? { started: false, streamed: false }
        if (typeof item.encrypted_content === "string" || item.encrypted_content === null)
          detail.encryptedContent = item.encrypted_content
        const summary = openAIReasoningSummary(item)
        if (!detail.streamed && summary) {
          detail.streamed = true
          for (const output of lifecycle.delta(
            item.id,
            summary,
            openAIReasoningMetadata(item.id, detail.encryptedContent),
          ))
            yield output
        }
        reasoning.delete(item.id)
        if (!lifecycle.has(item.id) && !detail.started)
          for (const output of lifecycle.start(item.id, openAIReasoningMetadata(item.id, detail.encryptedContent)))
            yield output
        for (const output of lifecycle.end(item.id, openAIReasoningMetadata(item.id, detail.encryptedContent)))
          yield output
      }
    }
    if (value?.type === "error") {
      for (const output of lifecycle.endAll()) yield output
      throw new Error(providerError(value))
    }
    if (value?.type === "response.failed") {
      for (const output of lifecycle.endAll()) yield output
      throw new Error(providerError(record(record(value.response)?.error) ?? record(value.response) ?? value))
    }
    if (value?.type === "response.incomplete") {
      for (const output of lifecycle.endAll()) yield output
      calls.clear()
      completedCalls.length = 0
      const reason = record(record(value.response)?.incomplete_details)?.reason
      yield {
        type: "finish",
        reason:
          reason === "max_output_tokens"
            ? "length"
            : reason === "content_filter"
              ? "content-filter"
              : "unknown",
      }
      return
    }
    if (value?.type === "response.completed") {
      for (const output of lifecycle.endAll()) yield output
      if (calls.size) throw new Error("OpenAI completed the response with an unfinished tool call")
      for (const call of completedCalls) yield { type: "tool-call", call }
      yield { type: "finish", reason: completedCalls.length ? "tool-calls" : "stop" }
      return
    }
  }
  for (const output of lifecycle.endAll()) yield output
  throw new Error("OpenAI ended the response stream without a completion event")
}

async function* streamAnthropic(input: ProviderRequest): AsyncGenerator<ProviderEvent> {
  const capability = outputTokenCapability(input.outputLimit)
  const variant = anthropicReasoningVariant(input.variant, capability)
  const maxTokens = generationOutputLimit(capability, record(variant?.thinking)?.budget_tokens)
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
      max_tokens: maxTokens,
      stream: true,
      ...(variant ?? {}),
    },
    input.signal,
    input.fetch,
  )

  const calls = new Map<number, { id: string; name: string; input: string }>()
  const completedCalls: ProviderToolCall[] = []
  const thinking = new Map<number, { id: string; signature: string }>()
  const lifecycle = new ProviderReasoningLifecycle()
  for await (const event of serverSentEvents(response, input.providerID)) {
    if (event.data === "[DONE]") {
      for (const output of lifecycle.endAll()) yield output
      yield { type: "finish", reason: "stop" }
      return
    }
    const value = parseRecord(event.data)
    const delta = record(value?.delta)
    if (
      value?.type === "content_block_delta" &&
      delta?.type === "text_delta" &&
      typeof delta.text === "string" &&
      delta.text
    ) {
      for (const output of lifecycle.endAll()) yield output
      yield { type: "text", delta: delta.text }
    }
    if (value?.type === "content_block_start" && typeof value.index === "number") {
      const block = record(value.content_block)
      if (block?.type === "thinking") {
        const detail = {
          id: `anthropic-reasoning-${value.index}`,
          signature: typeof block.signature === "string" ? block.signature : "",
        }
        thinking.set(value.index, detail)
        for (const output of lifecycle.endAll(detail.id)) yield output
        for (const output of lifecycle.start(detail.id)) yield output
        if (detail.signature) lifecycle.update(detail.id, { anthropic: { signature: detail.signature } })
        if (typeof block.thinking === "string" && block.thinking)
          for (const output of lifecycle.delta(detail.id, block.thinking)) yield output
      }
      if (block?.type === "redacted_thinking" && typeof block.data === "string") {
        const detail = { id: `anthropic-reasoning-${value.index}`, signature: "" }
        thinking.set(value.index, detail)
        for (const output of lifecycle.endAll(detail.id)) yield output
        for (const output of lifecycle.start(detail.id, { anthropic: { redactedData: block.data } })) yield output
      }
      if (block?.type === "text" && typeof block.text === "string" && block.text) {
        for (const output of lifecycle.endAll()) yield output
        yield { type: "text", delta: block.text }
      }
      if (block?.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") {
        for (const output of lifecycle.endAll()) yield output
        calls.set(value.index, { id: block.id, name: block.name, input: "" })
      }
    }
    if (value?.type === "content_block_delta" && delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
      const index = typeof value.index === "number" ? value.index : 0
      const detail = thinking.get(index) ?? { id: `anthropic-reasoning-${index}`, signature: "" }
      thinking.set(index, detail)
      for (const output of lifecycle.endAll(detail.id)) yield output
      for (const output of lifecycle.delta(detail.id, delta.thinking)) yield output
    }
    if (value?.type === "content_block_delta" && delta?.type === "signature_delta" && typeof delta.signature === "string") {
      const index = typeof value.index === "number" ? value.index : 0
      const detail = thinking.get(index) ?? { id: `anthropic-reasoning-${index}`, signature: "" }
      detail.signature += delta.signature
      thinking.set(index, detail)
      for (const output of lifecycle.start(detail.id)) yield output
      if (detail.signature) lifecycle.update(detail.id, { anthropic: { signature: detail.signature } })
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
      const detail = thinking.get(value.index)
      if (detail) {
        thinking.delete(value.index)
        for (const output of lifecycle.end(
          detail.id,
          detail.signature ? { anthropic: { signature: detail.signature } } : undefined,
        ))
          yield output
      }
      const call = calls.get(value.index)
      if (call) {
        calls.delete(value.index)
        for (const output of lifecycle.endAll()) yield output
        completedCalls.push(toolCall(call))
      }
    }
    if (value?.type === "error") {
      for (const output of lifecycle.endAll()) yield output
      throw new Error(providerError(value))
    }
    if (value?.type === "message_delta") {
      const reason = delta?.stop_reason
      for (const output of lifecycle.endAll()) yield output
      if (reason === "tool_use") {
        if (calls.size) throw new Error("Anthropic ended the response with an unfinished tool call")
        for (const call of completedCalls) yield { type: "tool-call", call }
      } else {
        calls.clear()
        completedCalls.length = 0
      }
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
      return
    }
    if (value?.type === "message_stop") {
      for (const output of lifecycle.endAll()) yield output
      calls.clear()
      completedCalls.length = 0
      yield { type: "finish", reason: "stop" }
      return
    }
  }
  for (const output of lifecycle.endAll()) yield output
  throw new Error("Anthropic ended the response stream without a completion event")
}

async function* streamGoogle(input: ProviderRequest): AsyncGenerator<ProviderEvent> {
  const capability = outputTokenCapability(input.outputLimit)
  const variant = googleReasoningVariant(input.variant, capability)
  const maxOutputTokens = generationOutputLimit(capability, record(variant?.thinkingConfig)?.thinkingBudget)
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
      generationConfig: { maxOutputTokens, ...(variant ?? {}) },
    },
    input.signal,
    input.fetch,
  )

  let callSequence = 0
  let reasoningSequence = 0
  let activeReasoningID: string | undefined
  let finish: ProviderFinishReason | undefined
  const completedCalls: ProviderToolCall[] = []
  const lifecycle = new ProviderReasoningLifecycle()
  for await (const event of serverSentEvents(response, input.providerID)) {
    if (event.data === "[DONE]") break
    const value = parseRecord(event.data)
    if (value?.error) {
      for (const output of lifecycle.endAll()) yield output
      throw new Error(providerError(record(value.error) ?? value))
    }
    const candidates = Array.isArray(value?.candidates) ? value.candidates : []
    for (const candidate of candidates) {
      const candidateValue = record(candidate)
      const content = record(candidateValue?.content)
      const parts = Array.isArray(content?.parts) ? content.parts : []
      for (const part of parts) {
        const item = record(part)
        if (item?.thought === true) {
          if (!activeReasoningID) {
            activeReasoningID = `google-reasoning-${reasoningSequence}`
            reasoningSequence += 1
            for (const output of lifecycle.start(activeReasoningID)) yield output
          }
          if (typeof item.thoughtSignature === "string" && item.thoughtSignature)
            lifecycle.update(activeReasoningID, { google: { thoughtSignature: item.thoughtSignature } })
          if (typeof item.text === "string" && item.text)
            for (const output of lifecycle.delta(activeReasoningID, item.text)) yield output
          continue
        }
        if (typeof item?.text === "string" && item.text) {
          for (const output of lifecycle.endAll()) yield output
          activeReasoningID = undefined
          yield { type: "text", delta: item.text }
        }
        const functionCall = record(item?.functionCall)
        if (typeof functionCall?.name !== "string") continue
        for (const output of lifecycle.endAll()) yield output
        activeReasoningID = undefined
        const input = record(functionCall.args) ?? {}
        callSequence += 1
        completedCalls.push({
          id: typeof functionCall.id === "string" ? functionCall.id : `gemini_tool_${callSequence}`,
          name: functionCall.name,
          input,
          metadata:
            typeof item?.thoughtSignature === "string" ? { thoughtSignature: item.thoughtSignature } : undefined,
        })
      }
      const reason = candidateValue?.finishReason
      if (reason === "STOP") finish = callSequence ? "tool-calls" : "stop"
      if (reason === "MAX_TOKENS") finish = "length"
      if (
        ["IMAGE_SAFETY", "RECITATION", "SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"].includes(
          String(reason),
        )
      )
        finish = "content-filter"
      if (reason === "MALFORMED_FUNCTION_CALL") {
        for (const output of lifecycle.endAll()) yield output
        throw new Error("Gemini returned a malformed function call")
      }
    }
  }
  for (const output of lifecycle.endAll()) yield output
  if (!finish) throw new Error("Google Gemini ended the response stream without a completion event")
  if (finish === "tool-calls") for (const call of completedCalls) yield { type: "tool-call", call }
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
  const lifecycle = new ProviderReasoningLifecycle()
  let reasoningSequence = 0
  let activeReasoning:
    | {
        id: string
        field: "reasoning" | "reasoning_content" | "reasoning_details"
        reasoningDetails: unknown[]
      }
    | undefined
  const closeReasoning = () => {
    const current = activeReasoning
    activeReasoning = undefined
    return current ? lifecycle.end(current.id, openAICompatibleReasoningMetadata(current)) : lifecycle.endAll()
  }
  for await (const event of serverSentEvents(response, input.providerID)) {
    if (event.data === "[DONE]") {
      for (const output of closeReasoning()) yield output
      throw new Error("The configured provider ended without a completion reason")
    }
    const value = parseRecord(event.data)
    const choices = Array.isArray(value?.choices) ? value.choices : []
    for (const choice of choices) {
      const item = record(choice)
      const delta = record(item?.delta)
      const reasoning = openAICompatibleReasoningDelta(delta)
      if (reasoning) {
        if (activeReasoning && activeReasoning.field !== reasoning.field)
          for (const output of closeReasoning()) yield output
        if (!activeReasoning) {
          activeReasoning = {
            id: `compatible-reasoning-${reasoningSequence}`,
            field: reasoning.field,
            reasoningDetails: [],
          }
          reasoningSequence += 1
          for (const output of lifecycle.start(activeReasoning.id, openAICompatibleReasoningMetadata(activeReasoning)))
            yield output
        }
        if (reasoning.reasoningDetails) {
          if (activeReasoning.reasoningDetails.length + reasoning.reasoningDetails.length > 1024)
            throw new Error("Provider reasoning metadata exceeded the 1024-entry browser limit")
          activeReasoning.reasoningDetails.push(...reasoning.reasoningDetails)
        }
        for (const output of lifecycle.delta(activeReasoning.id, reasoning.text)) yield output
      }
      if (typeof delta?.content === "string" && delta.content) {
        for (const output of closeReasoning()) yield output
        yield { type: "text", delta: delta.content }
      }
      const toolCalls = Array.isArray(delta?.tool_calls) ? delta.tool_calls : []
      if (toolCalls.length) for (const output of closeReasoning()) yield output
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
        for (const output of closeReasoning()) yield output
        const hasToolCall = calls.size > 0
        const reason = openAIChatFinish(item.finish_reason, hasToolCall)
        if (reason === "tool-calls")
          for (const [index, call] of [...calls.entries()].toSorted(([left], [right]) => left - right)) {
            calls.delete(index)
            yield { type: "tool-call", call: toolCall(call) }
          }
        calls.clear()
        yield { type: "finish", reason }
        return
      }
    }
    if (value?.error) {
      for (const output of closeReasoning()) yield output
      throw new Error(providerError(record(value.error) ?? value))
    }
  }
  for (const output of closeReasoning()) yield output
  throw new Error("The configured provider ended the response stream without a completion event")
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
  return messages.flatMap<Record<string, unknown>>((message) => {
    if (message.role === "user") return { role: "user", content: message.content }
    if (message.role === "tool") return { role: "tool", tool_call_id: message.callID, content: message.content }
    const reasoning = openAICompatibleReasoningFields(message.reasoning ?? [])
    if (!message.content && !message.toolCalls.length && !Object.keys(reasoning).length) return []
    return [
      {
        role: "assistant",
        content: message.content || null,
        ...reasoning,
        tool_calls: message.toolCalls.length
          ? message.toolCalls.map((call) => ({
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.input) },
            }))
          : undefined,
      },
    ]
  })
}

function openAICompatibleReasoningFields(reasoning: ProviderReasoning[]) {
  const text = { reasoning: [] as string[], reasoning_content: [] as string[] }
  const reasoningDetails: unknown[] = []
  reasoning.forEach((part) => {
    const compatible = part.metadata?.openaiCompatible
    if (!compatible) return
    if (compatible?.field === "reasoning_details" && compatible.reasoningDetails?.length) {
      reasoningDetails.push(...compatible.reasoningDetails)
      return
    }
    if (compatible?.field === "reasoning") {
      text.reasoning.push(part.text)
      return
    }
    text.reasoning_content.push(part.text)
  })
  return {
    ...(text.reasoning.length ? { reasoning: text.reasoning.join("") } : {}),
    ...(text.reasoning_content.length ? { reasoning_content: text.reasoning_content.join("") } : {}),
    ...(reasoningDetails.length ? { reasoning_details: reasoningDetails } : {}),
  }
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
              ...(message.reasoning ?? []).flatMap<Record<string, unknown>>((reasoning) => {
                const anthropic = reasoning.metadata?.anthropic
                if (typeof anthropic?.redactedData === "string")
                  return [{ type: "redacted_thinking", data: anthropic.redactedData }]
                const signature = anthropic?.signature
                if (!signature) return []
                return [{ type: "thinking", thinking: reasoning.text, signature }]
              }),
              ...(message.content ? [{ type: "text", text: message.content }] : []),
              ...message.toolCalls.map((call) => ({
                type: "tool_use",
                id: call.id,
                name: call.name,
                input: call.input,
              })),
            ]
    const previous = result.at(-1)
    if (!content.length) return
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
              ...(message.reasoning ?? [])
                .filter((reasoning) => reasoning.metadata?.google)
                .map((reasoning) => ({
                  text: reasoning.text,
                  thought: true,
                  ...(reasoning.metadata?.google?.thoughtSignature
                    ? { thoughtSignature: reasoning.metadata.google.thoughtSignature }
                    : {}),
                })),
              ...(message.content ? [{ text: message.content }] : []),
              ...message.toolCalls.map((call) => ({
                functionCall: { name: call.name, args: call.input },
                ...(call.metadata?.thoughtSignature ? { thoughtSignature: call.metadata.thoughtSignature } : {}),
              })),
            ]
    const previous = result.at(-1)
    if (!parts.length) return
    if (previous?.role === role) {
      previous.parts.push(...parts)
      return
    }
    result.push({ role, parts })
  })
  return result
}

const openAIEfforts = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"])
const anthropicEfforts = new Set(["low", "medium", "high", "xhigh", "max"])
const googleThinkingLevels = new Set(["MINIMAL", "LOW", "MEDIUM", "HIGH"])

function openAIReasoningVariant(value: unknown) {
  const reasoning = record(record(value)?.reasoning)
  if (!reasoning || typeof reasoning.effort !== "string" || !openAIEfforts.has(reasoning.effort)) return
  if (reasoning.summary !== undefined && reasoning.summary !== "auto") return
  return { effort: reasoning.effort, summary: "auto" as const }
}

function anthropicReasoningVariant(value: unknown, maxTokens: number) {
  const input = record(value)
  const thinking = record(input?.thinking)
  const output = record(input?.output_config)
  if (
    thinking?.type === "adaptive" &&
    typeof output?.effort === "string" &&
    anthropicEfforts.has(output.effort)
  ) {
    if (thinking.display !== undefined && thinking.display !== "summarized") return
    return {
      thinking: { type: "adaptive", ...(thinking.display === "summarized" ? { display: "summarized" } : {}) },
      output_config: { effort: output.effort },
    }
  }
  if (
    thinking?.type === "enabled" &&
    typeof thinking.budget_tokens === "number" &&
    Number.isInteger(thinking.budget_tokens) &&
    thinking.budget_tokens > 0 &&
    thinking.budget_tokens < maxTokens
  ) {
    if (output !== undefined && (typeof output.effort !== "string" || !anthropicEfforts.has(output.effort))) return
    return {
      thinking: { type: "enabled", budget_tokens: thinking.budget_tokens },
      ...(typeof output?.effort === "string" ? { output_config: { effort: output.effort } } : {}),
    }
  }
  return
}

function googleReasoningVariant(value: unknown, maxOutputTokens: number) {
  const thinking = record(record(record(value)?.generationConfig)?.thinkingConfig)
  if (!thinking || thinking.includeThoughts !== true) return
  if (typeof thinking.thinkingLevel === "string" && googleThinkingLevels.has(thinking.thinkingLevel))
    return { thinkingConfig: { includeThoughts: true, thinkingLevel: thinking.thinkingLevel } }
  if (
    typeof thinking.thinkingBudget === "number" &&
    Number.isInteger(thinking.thinkingBudget) &&
    thinking.thinkingBudget >= 0 &&
    thinking.thinkingBudget < maxOutputTokens
  )
    return { thinkingConfig: { includeThoughts: true, thinkingBudget: thinking.thinkingBudget } }
  return
}

function openAIReasoningMetadata(itemID: string, encryptedContent?: string | null): ProviderReasoningMetadata {
  return {
    openai: {
      itemID,
      ...(encryptedContent !== undefined ? { encryptedContent } : {}),
    },
  }
}

function openAIReasoningSummary(item: Record<string, unknown>) {
  if (!Array.isArray(item.summary)) return ""
  return item.summary
    .flatMap((value) => {
      const part = record(value)
      return part?.type === "summary_text" && typeof part.text === "string" ? [part.text] : []
    })
    .join("")
}

function openAICompatibleReasoningDelta(delta: Record<string, unknown> | undefined) {
  if (!delta) return
  if (delta.reasoning_details !== undefined && delta.reasoning_details !== null) {
    const reasoningDetails = Array.isArray(delta.reasoning_details)
      ? delta.reasoning_details
      : [delta.reasoning_details]
    const text = reasoningDetails.map(openAICompatibleReasoningText).join("")
    return {
      field: "reasoning_details" as const,
      text:
        text ||
        (typeof delta.reasoning_content === "string"
          ? delta.reasoning_content
          : typeof delta.reasoning === "string"
            ? delta.reasoning
            : ""),
      reasoningDetails,
    }
  }
  if (typeof delta.reasoning_content === "string" && delta.reasoning_content)
    return { field: "reasoning_content" as const, text: delta.reasoning_content }
  if (typeof delta.reasoning === "string" && delta.reasoning)
    return { field: "reasoning" as const, text: delta.reasoning }
  return
}

function openAICompatibleReasoningText(value: unknown): string {
  if (typeof value === "string") return value
  const input = record(value)
  if (!input) return ""
  for (const field of ["text", "content", "summary", "reasoning", "reasoning_content"])
    if (typeof input[field] === "string") return input[field]
  return input.delta === value ? "" : openAICompatibleReasoningText(input.delta)
}

function openAICompatibleReasoningMetadata(input: {
  field: "reasoning" | "reasoning_content" | "reasoning_details"
  reasoningDetails: unknown[]
}): ProviderReasoningMetadata | undefined {
  return {
    openaiCompatible: {
      field: input.field,
      ...(input.reasoningDetails.length ? { reasoningDetails: [...input.reasoningDetails] } : {}),
    },
  }
}

function toolCall(value: { id: string; name: string; input: string }): ProviderToolCall {
  if (!value.name) throw new Error("Provider returned a tool call without a name")
  const parsed = value.input.trim() ? parseRecord(value.input) : {}
  if (!parsed) throw new Error(`Provider returned invalid input for tool ${value.name}`)
  return { id: value.id, name: value.name, input: parsed }
}

function openAIChatFinish(value: string, hasToolCall: boolean): ProviderFinishReason {
  if (value === "tool_calls" || value === "function_call") return "tool-calls"
  if (value === "stop") return hasToolCall ? "tool-calls" : "stop"
  if (value === "length") return "length"
  if (value === "content_filter") return "content-filter"
  return "unknown"
}

function outputTokenCapability(value: number | undefined) {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) return 8192
  return Math.min(value, 128_000)
}

function generationOutputLimit(capability: number, thinkingBudget: unknown) {
  const ordinary = Math.min(capability, 32_000)
  if (typeof thinkingBudget !== "number" || !Number.isInteger(thinkingBudget) || thinkingBudget <= 0)
    return ordinary
  return Math.min(capability, Math.max(ordinary, thinkingBudget + 8192))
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
      ["maxLength", value.maxLength],
      ["minimum", value.minimum],
      ["maximum", value.maximum],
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
    if (!contentType.startsWith("text/event-stream")) {
      void response.body?.cancel().catch(() => undefined)
      throw new Error(`Provider returned an unsupported content type: ${contentType || "missing"}`)
    }
    return response
  }
  const detail = await providerErrorPreview(response).catch(() => "")
  throw new ProviderHTTPError(providerID, response.status, detail, Object.fromEntries(response.headers.entries()))
}

async function providerErrorPreview(response: Response) {
  if (!response.body) return ""
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let complete = false
  try {
    while (total < 4096) {
      const result = await reader.read()
      if (result.done) {
        complete = true
        break
      }
      const remaining = 4096 - total
      const chunk = result.value.subarray(0, remaining)
      chunks.push(chunk)
      total += chunk.byteLength
      if (result.value.byteLength > remaining) break
    }
  } finally {
    if (!complete) void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  chunks.forEach((chunk) => {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  })
  return new TextDecoder().decode(bytes)
}

async function* serverSentEvents(response: Response, providerID: string): AsyncGenerator<ServerSentEvent> {
  if (!response.body) throw new Error("Provider response did not include a stream")
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let total = 0
  let complete = false

  try {
    while (true) {
      const result = await reader.read().catch((error) => {
        throw new ProviderTransportError(providerID, "stream", error instanceof Error ? error.message : String(error))
      })
      total += result.value?.byteLength ?? 0
      if (total > maxProviderResponseBytes)
        throw new Error("Provider response exceeded the 16 MiB browser limit")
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
      if (result.done) {
        complete = true
        break
      }
    }
    const event = parseEvent(buffer)
    if (event) yield event
  } finally {
    if (!complete) void reader.cancel().catch(() => undefined)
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
