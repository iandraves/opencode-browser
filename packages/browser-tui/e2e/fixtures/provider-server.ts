const port = Number(process.env.PLAYWRIGHT_PROVIDER_PORT ?? 4174)
const requests = new Map<string, Record<string, unknown>[]>()
const encoder = new TextEncoder()

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/health") return new Response("ok")

    const run = url.searchParams.get("run") ?? "default"
    const scenario = url.searchParams.get("scenario") ?? "text"
    const origin = request.headers.get("origin") ?? ""
    const cors =
      scenario === "deny"
        ? {}
        : {
            "access-control-allow-origin": origin,
            "access-control-allow-methods": "GET, POST, OPTIONS",
            "access-control-allow-headers": "accept, authorization, content-type",
            "access-control-expose-headers": "content-type, x-request-id",
            vary: "Origin",
          }

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors })
    if (url.pathname === "/requests" && request.method === "GET")
      return Response.json(requests.get(run) ?? [], { headers: cors })
    if (url.pathname === "/reset" && request.method === "POST") {
      requests.delete(run)
      return Response.json(true, { headers: cors })
    }
    if (url.pathname !== "/v1/chat/completions" || request.method !== "POST")
      return new Response("Not found", { status: 404 })

    const entries = requests.get(run) ?? []
    const body = (await request.json()) as Record<string, unknown>
    entries.push({
      body,
      origin,
      referer: request.headers.get("referer"),
      authorization: request.headers.get("authorization"),
    })
    requests.set(run, entries)

    if (scenario === "wrong-content")
      return new Response("<html>provider challenge</html>", {
        headers: { ...cors, "content-type": "text/html" },
      })
    if (scenario === "http-error" || (scenario === "recover" && entries.length === 1))
      return Response.json(
        { error: { message: "rate limited" } },
        { status: 429, headers: { ...cors, "x-request-id": "provider-request-1" } },
      )

    const chunks = providerChunks(scenario, entries.length)
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const write = (index: number) => {
          if (cancelled) return
          const chunk = chunks[index]
          if (chunk === undefined) {
            controller.close()
            return
          }
          controller.enqueue(encoder.encode(chunk))
        setTimeout(() => write(index + 1), scenario === "reasoning" ? 350 : 40)
        }
        setTimeout(() => write(0), scenario === "slow" ? 2_000 : scenario === "spinner" ? 3_000 : 300)
      },
      cancel() {
        cancelled = true
      },
    })
    return new Response(stream, {
      headers: {
        ...cors,
        "cache-control": "no-store",
        "content-type": "text/event-stream",
        "x-request-id": `provider-request-${entries.length}`,
      },
    })
  },
})

function providerChunks(scenario: string, requestNumber: number) {
  if (scenario === "reasoning")
    return [
      'data: {"choices":[{"delta":{"reasoning_content":"Inspecting the workspace. "},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning_content":"The files are consistent."},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{"content":"Reasoning lifecycle complete."},"finish_reason":"stop"}]}\n\n',
    ]
  if (scenario === "long-layout") {
    const content = [
      "LAYOUT_FIRST_LINE",
      ...Array.from({ length: 160 }, (_, index) => `streamed line ${String(index + 1).padStart(3, "0")} ${"x".repeat(90)}`),
      "LAYOUT_LAST_LINE",
    ].join("\n")
    return Array.from({ length: 8 }, (_, index) => {
      const start = Math.floor((content.length * index) / 8)
      const end = Math.floor((content.length * (index + 1)) / 8)
      return `data: ${JSON.stringify({ choices: [{ delta: { content: content.slice(start, end) }, finish_reason: index === 7 ? "stop" : null }] })}\n\n`
    })
  }
  if (scenario === "long-single-line-write") {
    if (requestNumber === 1) {
      const content = `<!doctype html><style>.LONG_SINGLE_LINE_STYLE{--payload:${"x".repeat(720)};color:#fff}</style><main class="LONG_SINGLE_LINE_STYLE">layout</main>`
      return [
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_long_write", function: { name: "write", arguments: JSON.stringify({ filePath: "long-single-line.html", content }) } }] }, finish_reason: "tool_calls" }] })}\n\n`,
      ]
    }
    return [
      `data: ${JSON.stringify({ choices: [{ delta: { content: "LONG_SINGLE_LINE_WRITE_COMPLETE" }, finish_reason: "stop" }] })}\n\n`,
    ]
  }
  if (scenario === "ripgrep") {
    if (requestNumber === 1)
      return [
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_ripgrep_write", function: { name: "write", arguments: JSON.stringify({ filePath: "src/search.ts", content: "const needle = 1\nconst needful = 2\n" }) } }] }, finish_reason: "tool_calls" }] })}\n\n`,
      ]
    if (requestNumber === 2)
      return [
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_ripgrep", function: { name: "grep", arguments: JSON.stringify({ pattern: "need(le|ful)", include: "**/*.{ts,tsx}" }) } }] }, finish_reason: "tool_calls" }] })}\n\n`,
      ]
    return [
      `data: ${JSON.stringify({ choices: [{ delta: { content: "Ripgrep execution complete." }, finish_reason: "stop" }] })}\n\n`,
    ]
  }
  if (scenario === "websearch") {
    if (requestNumber === 1)
      return [
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [
          { index: 0, id: "call_websearch", function: { name: "websearch", arguments: JSON.stringify({ query: "current browser standards", numResults: 2 }) } },
          { index: 1, id: "call_post_search_python", function: { name: "python", arguments: JSON.stringify({ code: "print('must not run')" }) } },
        ] }, finish_reason: "tool_calls" }] })}\n\n`,
      ]
    return [
      `data: ${JSON.stringify({ choices: [{ delta: { content: "Web search execution complete." }, finish_reason: "stop" }] })}\n\n`,
    ]
  }
  if (
    scenario === "python" ||
    scenario === "python-timeout" ||
    scenario === "python-output-limit" ||
    scenario === "python-cancel"
  ) {
    if (requestNumber === 1 && scenario === "python")
      return [
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_python_write", function: { name: "write", arguments: JSON.stringify({ filePath: "python-input.txt", content: "workspace snowman: \u2603\n" }) } }] }, finish_reason: "tool_calls" }] })}\n\n`,
      ]
    if ((requestNumber === 2 && scenario === "python") || (requestNumber === 1 && scenario !== "python")) {
      const code =
        scenario === "python"
          ? [
              "print(open('python-input.txt').read(), end='')",
              "try:",
              " open('python-input.txt', 'w').write('changed')",
              "except Exception as error:",
              " print(type(error).__name__, error)",
              "try:",
              " import js",
              " print('js available')",
              "except ImportError:",
              " print('js blocked')",
              "try:",
              " import socket",
              " print('socket available')",
              "except ImportError:",
              " print('socket blocked')",
              "print('python complete', end='')",
            ].join("\n")
          : scenario === "python-output-limit"
            ? "print('x' * 65534 + '\\u2603', end='')"
            : "while True:\n pass"
      return [
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_python", function: { name: "python", arguments: JSON.stringify({ code }) } }] }, finish_reason: "tool_calls" }] })}\n\n`,
      ]
    }
    if (requestNumber === 3 && scenario === "python")
      return [
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_python_read", function: { name: "read", arguments: JSON.stringify({ filePath: "python-input.txt" }) } }] }, finish_reason: "tool_calls" }] })}\n\n`,
      ]
    const content =
      scenario === "python"
        ? "MicroPython execution complete."
        : scenario === "python-timeout"
          ? "Python timeout received."
          : scenario === "python-output-limit"
            ? "Python output limit received."
          : "Recovered after Python cancellation."
    return [`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }] })}\n\n`]
  }
  if (scenario === "execute" || scenario === "execute-timeout" || scenario === "execute-cancel") {
    if (requestNumber === 1) {
      const code =
        scenario === "execute-timeout"
          ? "while (true) {}"
          : scenario === "execute-cancel"
            ? [
                'await tools.write({ filePath: "cancelled-write.txt", content: "persisted\\n" })',
                "while (true) {}",
              ].join("\n")
          : [
              "const [wrote] = await Promise.all([",
              '  tools.write({ filePath: "answer.txt", content: "42\\n" }),',
              '  tools.write({ filePath: "second.txt", content: "second\\n" }),',
              "])",
              'const read = await tools.read({ filePath: "answer.txt" })',
              "return { answer: 6 * 7, wrote, read, fetch: typeof fetch, indexedDB: typeof indexedDB, self: typeof self }",
            ].join("\n")
      return [
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_execute", function: { name: "execute", arguments: JSON.stringify({ code }) } }] }, finish_reason: "tool_calls" }] })}\n\n`,
      ]
    }
    const content =
      scenario === "execute-timeout"
        ? "Execution timeout received."
        : scenario === "execute-cancel"
          ? "Recovered after execution cancellation."
          : "Confined execution complete."
    return [`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }] })}\n\n`]
  }
  if (scenario !== "tools")
    return [`data: ${JSON.stringify({ choices: [{ delta: { content: "CORS_OK" }, finish_reason: "stop" }] })}\n\n`]
  if (requestNumber === 1)
    return [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_write","function":{"name":"write","arguments":"{\\"filePath\\":\\"hello.txt\\","}}]},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"content\\":\\"hello from tool\\\\n\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
    ]
  if (requestNumber === 3)
    return [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_edit","function":{"name":"edit","arguments":"{\\"filePath\\":\\"hello.txt\\",\\"oldString\\":\\"hello\\",\\"newString\\":\\"HELLO\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
    ]
  const content =
    requestNumber === 2
      ? "Created hello.txt in the browser workspace."
      : [
          "Updated hello.txt in the browser workspace.",
          "",
          "## Summary",
          "",
          "- **Changed** the greeting",
          "- [Docs](https://example.com)",
          "",
          "```ts",
          "const answer = 42",
          "```",
          "",
          "| File | Status |",
          "| --- | --- |",
          "| hello.txt | updated |",
        ].join("\n")
  return [
    `data: ${JSON.stringify({ choices: [{ delta: { content: content.slice(0, Math.ceil(content.length / 2)) }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: content.slice(Math.ceil(content.length / 2)) }, finish_reason: "stop" }] })}\n\n`,
  ]
}

console.log(`Browser provider fixture listening on ${server.url}`)
