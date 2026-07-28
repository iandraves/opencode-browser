import { describe, expect, test } from "bun:test"
import {
  ProviderHTTPError,
  ProviderTransportError,
  streamProvider,
  validateCustomEndpoint,
  type ProviderEvent,
  type ProviderFetch,
  type ProviderRequest,
} from "./provider"

describe("validateCustomEndpoint", () => {
  test("accepts HTTPS and local HTTP endpoints", () => {
    expect(validateCustomEndpoint("https://provider.example/v1/chat/completions")).toBe(
      "https://provider.example/v1/chat/completions",
    )
    expect(validateCustomEndpoint("http://localhost:11434/v1/chat/completions")).toBe(
      "http://localhost:11434/v1/chat/completions",
    )
  })

  test("rejects insecure remote endpoints", () => {
    expect(() => validateCustomEndpoint("http://provider.example/v1/chat/completions")).toThrow(
      "Custom provider endpoints must use HTTPS",
    )
    expect(() => validateCustomEndpoint("http://[::1]:11434/v1/chat/completions")).toThrow(
      "Custom provider endpoints must use HTTPS",
    )
  })

  test("rejects embedded credentials and fragments", () => {
    expect(() => validateCustomEndpoint("https://user:secret@provider.example/v1/chat/completions")).toThrow(
      "Custom provider endpoints cannot contain credentials",
    )
    expect(() => validateCustomEndpoint("https://provider.example/v1/chat/completions#secret")).toThrow(
      "Custom provider endpoints cannot contain a URL fragment",
    )
  })
})

const tool = {
  name: "write",
  description: "Write a workspace file",
  inputSchema: {
    type: "object",
    properties: { filePath: { type: "string" }, content: { type: "string" } },
    required: ["filePath", "content"],
  },
}

async function providerEvents(providerID: string, values: unknown[], options: Partial<ProviderRequest> = {}) {
  let body: Record<string, unknown> | undefined
  let url = ""
  let requestInit: RequestInit | undefined
  const fetcher: ProviderFetch = async (input, init) => {
    url = String(input)
    requestInit = init
    body = JSON.parse(String(init?.body)) as Record<string, unknown>
    return new Response(
      values.map((value) => `data: ${typeof value === "string" ? value : JSON.stringify(value)}\n\n`).join(""),
      {
        headers: { "content-type": "text/event-stream" },
      },
    )
  }
  const request: ProviderRequest = {
    providerID,
    model: "test-model",
    key: "test-key",
    endpoint: providerID === "openai-compatible" ? "https://provider.example/v1/chat/completions" : undefined,
    system: "Test system context",
    messages: [{ role: "user", content: "Create a file" }],
    tools: [tool],
    signal: new AbortController().signal,
    fetch: fetcher,
    ...options,
  }
  const events: ProviderEvent[] = []
  for await (const event of streamProvider(request)) events.push(event)
  return { body: body!, events, requestInit: requestInit!, url }
}

describe("provider tool calls", () => {
  test("parses OpenAI Responses function calls", async () => {
    const result = await providerEvents("openai", [
      {
        type: "response.output_item.added",
        item: { type: "function_call", id: "item_1", call_id: "call_1", name: "write", arguments: "" },
      },
      { type: "response.function_call_arguments.delta", item_id: "item_1", delta: '{"filePath":"hello.txt"}' },
      {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          id: "item_1",
          call_id: "call_1",
          name: "write",
          arguments: '{"filePath":"hello.txt","content":"hello"}',
        },
      },
      { type: "response.completed", response: {} },
    ])

    expect(result.events).toEqual([
      {
        type: "tool-call",
        call: { id: "call_1", name: "write", input: { filePath: "hello.txt", content: "hello" } },
      },
      { type: "finish", reason: "tool-calls" },
    ])
    expect(result.body.tools).toEqual([
      { type: "function", name: "write", description: tool.description, parameters: tool.inputSchema, strict: false },
    ])
    expect(result.body.include).toBeUndefined()
    expect(result.body.store).toBe(false)
    expect(result.requestInit).toMatchObject({
      method: "POST",
      mode: "cors",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
    })
    expect(new Headers(result.requestInit.headers).get("Authorization")).toBe("Bearer test-key")
  })

  test("accumulates OpenAI-compatible tool arguments", async () => {
    const result = await providerEvents("openai-compatible", [
      {
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, id: "call_1", function: { name: "write", arguments: '{"filePath":' } }],
            },
            finish_reason: null,
          },
        ],
      },
      {
        choices: [
          {
            delta: { tool_calls: [{ index: 0, function: { arguments: '"hello.txt","content":"hello"}' } }] },
            finish_reason: "tool_calls",
          },
        ],
      },
      "[DONE]",
    ])

    expect(result.events[0]).toEqual({
      type: "tool-call",
      call: { id: "call_1", name: "write", input: { filePath: "hello.txt", content: "hello" } },
    })
    expect(result.events[1]).toEqual({ type: "finish", reason: "tool-calls" })
    expect(result.url).toBe("https://provider.example/v1/chat/completions")
  })

  test("parses Anthropic tool input deltas", async () => {
    const result = await providerEvents("anthropic", [
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "call_1", name: "write" } },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"filePath":"hello.txt"}' },
      },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "tool_use" } },
    ])

    expect(result.events[0]).toEqual({
      type: "tool-call",
      call: { id: "call_1", name: "write", input: { filePath: "hello.txt" } },
    })
    expect(result.events[1]).toEqual({ type: "finish", reason: "tool-calls" })
    expect(result.body.tools).toEqual([
      { name: "write", description: tool.description, input_schema: tool.inputSchema },
    ])
  })

  test("parses Gemini structured function calls", async () => {
    const result = await providerEvents(
      "google",
      [
        {
          candidates: [
            {
              finishReason: "STOP",
              content: {
                parts: [
                  {
                    functionCall: { name: "write", args: { filePath: "hello.txt", content: "hello" } },
                    thoughtSignature: "signature",
                  },
                ],
              },
            },
          ],
        },
      ],
      {
        tools: [
          {
            name: "bounded",
            description: "Bounded input",
            inputSchema: {
              type: "object",
              properties: {
                query: { type: "string", minLength: 1, maxLength: 500 },
                count: { type: "integer", minimum: 1, maximum: 10 },
              },
              additionalProperties: false,
            },
          },
        ],
      },
    )

    expect(result.events[0]).toEqual({
      type: "tool-call",
      call: {
        id: "gemini_tool_1",
        name: "write",
        input: { filePath: "hello.txt", content: "hello" },
        metadata: { thoughtSignature: "signature" },
      },
    })
    expect(result.events[1]).toEqual({ type: "finish", reason: "tool-calls" })
    expect(JSON.stringify(result.body.tools)).not.toContain("additionalProperties")
    expect(result.body.tools).toEqual([
      {
        functionDeclarations: [
          {
            name: "bounded",
            description: "Bounded input",
            parameters: {
              type: "object",
              properties: {
                query: { type: "string", minLength: 1, maxLength: 500 },
                count: { type: "integer", minimum: 1, maximum: 10 },
              },
            },
          },
        ],
      },
    ])
  })

  test("does not execute tool calls from incomplete provider responses", async () => {
    const openai = await providerEvents("openai", [
      {
        type: "response.output_item.added",
        item: {
          type: "function_call",
          id: "item_1",
          call_id: "call_1",
          name: "write",
          arguments: '{"filePath":"hello.txt"}',
        },
      },
      { type: "response.incomplete", response: { incomplete_details: { reason: "max_output_tokens" } } },
    ])
    expect(openai.events).toEqual([{ type: "finish", reason: "length" }])

    const anthropic = await providerEvents("anthropic", [
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "call_1", name: "write" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: '{"filePath":"hello.txt"}' },
      },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "max_tokens" } },
    ])
    expect(anthropic.events).toEqual([{ type: "finish", reason: "length" }])

    const google = await providerEvents("google", [
      {
        candidates: [
          {
            finishReason: "MAX_TOKENS",
            content: { parts: [{ functionCall: { name: "write", args: { filePath: "hello.txt" } } }] },
          },
        ],
      },
    ])
    expect(google.events).toEqual([{ type: "finish", reason: "length" }])

    const compatible = await providerEvents("openai-compatible", [
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  function: { name: "write", arguments: '{"filePath":"hello.txt"}' },
                },
              ],
            },
            finish_reason: "length",
          },
        ],
      },
    ])
    expect(compatible.events).toEqual([{ type: "finish", reason: "length" }])
  })

  test("preserves OpenAI reasoning continuation metadata", async () => {
    const result = await providerEvents(
      "openai",
      [
        {
          type: "response.output_item.added",
          item: { type: "reasoning", id: "reason_1", encrypted_content: "encrypted" },
        },
        { type: "response.reasoning_summary_text.delta", item_id: "reason_1", delta: "Checked the workspace." },
        {
          type: "response.output_item.done",
          item: { type: "reasoning", id: "reason_1", encrypted_content: "encrypted" },
        },
        { type: "response.completed", response: {} },
      ],
      {
        reasoning: true,
        messages: [
          {
            role: "assistant",
            content: "",
            toolCalls: [],
            reasoning: [
              {
                text: "Earlier reasoning",
                metadata: { openai: { itemID: "reason_0", encryptedContent: "earlier-encrypted" } },
              },
            ],
          },
        ],
      },
    )

    expect(result.events.slice(0, 3)).toEqual([
      {
        type: "reasoning-start",
        id: "reason_1",
        metadata: { openai: { itemID: "reason_1", encryptedContent: "encrypted" } },
      },
      { type: "reasoning-delta", id: "reason_1", delta: "Checked the workspace." },
      {
        type: "reasoning-end",
        id: "reason_1",
        metadata: { openai: { itemID: "reason_1", encryptedContent: "encrypted" } },
      },
    ])
    expect((result.body.input as Record<string, unknown>[])[0]).toEqual({
      type: "reasoning",
      id: "reason_0",
      summary: [{ type: "summary_text", text: "Earlier reasoning" }],
      encrypted_content: "earlier-encrypted",
    })
    expect(result.body.include).toEqual(["reasoning.encrypted_content"])
    expect(result.body.reasoning).toEqual({ summary: "auto" })
  })

  test("normalizes Anthropic, Gemini, and compatible reasoning deltas", async () => {
    const anthropic = await providerEvents("anthropic", [
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Check files." } },
      { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "signed" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" } },
    ])
    expect(anthropic.events.slice(0, 3)).toEqual([
      { type: "reasoning-start", id: "anthropic-reasoning-0" },
      { type: "reasoning-delta", id: "anthropic-reasoning-0", delta: "Check files." },
      {
        type: "reasoning-end",
        id: "anthropic-reasoning-0",
        metadata: { anthropic: { signature: "signed" } },
      },
    ])

    const google = await providerEvents("google", [
      {
        candidates: [
          {
            finishReason: "STOP",
            content: { parts: [{ thought: true, text: "Check files.", thoughtSignature: "signed" }, { text: "Done." }] },
          },
        ],
      },
    ])
    expect(google.events.slice(0, 4)).toEqual([
      { type: "reasoning-start", id: "google-reasoning-0" },
      { type: "reasoning-delta", id: "google-reasoning-0", delta: "Check files." },
      {
        type: "reasoning-end",
        id: "google-reasoning-0",
        metadata: { google: { thoughtSignature: "signed" } },
      },
      { type: "text", delta: "Done." },
    ])

    const compatible = await providerEvents("openai-compatible", [
      { choices: [{ delta: { reasoning_content: "Check files." }, finish_reason: null }] },
      { choices: [{ delta: { content: "Done." }, finish_reason: "stop" }] },
      "[DONE]",
    ])
    expect(compatible.events.slice(0, 4)).toEqual([
      { type: "reasoning-start", id: "compatible-reasoning-0" },
      { type: "reasoning-delta", id: "compatible-reasoning-0", delta: "Check files." },
      { type: "reasoning-end", id: "compatible-reasoning-0" },
      { type: "text", delta: "Done." },
    ])
  })

  test("merges validated reasoning variants into native request bodies", async () => {
    const openai = await providerEvents("openai", [{ type: "response.completed", response: {} }], {
      variant: { reasoning: { effort: "high", summary: "auto" } },
    })
    expect(openai.body.reasoning).toEqual({ effort: "high", summary: "auto" })

    const anthropic = await providerEvents(
      "anthropic",
      [{ type: "message_delta", delta: { stop_reason: "end_turn" } }],
      {
        outputLimit: 128_000,
        variant: { thinking: { type: "adaptive", display: "summarized" }, output_config: { effort: "high" } },
      },
    )
    expect(anthropic.body).toMatchObject({
      max_tokens: 32_000,
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "high" },
    })

    const google = await providerEvents(
      "google",
      [{ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "Done." }] } }] }],
      {
        outputLimit: 65_536,
        variant: { generationConfig: { thinkingConfig: { includeThoughts: true, thinkingLevel: "HIGH" } } },
      },
    )
    expect(google.body.generationConfig).toEqual({
      maxOutputTokens: 32_000,
      thinkingConfig: { includeThoughts: true, thinkingLevel: "HIGH" },
    })

    const opus = await providerEvents(
      "anthropic",
      [{ type: "message_delta", delta: { stop_reason: "end_turn" } }],
      {
        outputLimit: 64_000,
        variant: {
          thinking: { type: "enabled", budget_tokens: 16_000 },
          output_config: { effort: "high" },
        },
      },
    )
    expect(opus.body).toMatchObject({
      max_tokens: 32_000,
      thinking: { type: "enabled", budget_tokens: 16_000 },
      output_config: { effort: "high" },
    })

    const geminiBudget = await providerEvents(
      "google",
      [{ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "Done." }] } }] }],
      {
        outputLimit: 65_536,
        variant: {
          generationConfig: { thinkingConfig: { includeThoughts: true, thinkingBudget: 32_768 } },
        },
      },
    )
    expect(geminiBudget.body.generationConfig).toEqual({
      maxOutputTokens: 40_960,
      thinkingConfig: { includeThoughts: true, thinkingBudget: 32_768 },
    })
  })
})

describe("provider transport failures", () => {
  const request = (fetch: ProviderFetch): ProviderRequest => ({
    providerID: "openai",
    model: "gpt-4.1-mini",
    key: "test-key",
    system: "Test system context",
    messages: [{ role: "user", content: "Hello" }],
    tools: [],
    signal: new AbortController().signal,
    fetch,
  })

  test("normalizes opaque browser request failures", async () => {
    const run = async () => {
      for await (const _event of streamProvider(request(async () => Promise.reject(new TypeError("Load failed"))))) {
        // no events expected
      }
    }
    await expect(run()).rejects.toMatchObject({
      name: "ProviderTransportError",
      code: "provider_transport",
      providerID: "openai",
      phase: "request",
      browserMessage: "Load failed",
    })
    await expect(run()).rejects.toThrow("did not return a browser-readable response")
  })

  test("preserves readable HTTP failures and retryability", async () => {
    const run = async (status: number) => {
      for await (const _event of streamProvider(
        request(async () =>
          Promise.resolve(
            new Response('{"error":"rate limited"}', {
              status,
              headers: { "content-type": "application/json", "x-request-id": "request-1" },
            }),
          ),
        ),
      )) {
        // no events expected
      }
    }
    const error = await run(429).catch((value: unknown) => value)
    expect(error).toBeInstanceOf(ProviderHTTPError)
    expect(error).toMatchObject({
      status: 429,
      isRetryable: true,
      responseBody: '{"error":"rate limited"}',
      responseHeaders: expect.objectContaining({ "x-request-id": "request-1" }),
    })
    expect(await run(401).catch((value: unknown) => value)).toMatchObject({ status: 401, isRetryable: false })
  })

  test("distinguishes interrupted streams from request failures", async () => {
    let reads = 0
    const stream = new ReadableStream({
      pull(controller) {
        reads += 1
        if (reads === 1) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"Hi"}\n\n'))
          return
        }
        controller.error(new TypeError("Load failed"))
      },
    })
    const events: ProviderEvent[] = []
    const run = async () => {
      for await (const event of streamProvider(
        request(async () =>
          Promise.resolve(new Response(stream, { headers: { "content-type": "text/event-stream" } })),
        ),
      ))
        events.push(event)
    }
    await expect(run()).rejects.toMatchObject({
      name: "ProviderTransportError",
      phase: "stream",
      browserMessage: "Load failed",
    })
    expect(events).toEqual([{ type: "text", delta: "Hi" }])
  })

  test("rejects non-stream success responses", async () => {
    const run = async () => {
      for await (const _event of streamProvider(
        request(async () =>
          Promise.resolve(new Response("<html>blocked</html>", { headers: { "content-type": "text/html" } })),
        ),
      )) {
        // no events expected
      }
    }
    await expect(run()).rejects.toThrow("unsupported content type: text/html")
  })
})
