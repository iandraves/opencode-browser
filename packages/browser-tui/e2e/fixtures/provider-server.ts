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
          setTimeout(() => write(index + 1), 40)
        }
        setTimeout(() => write(0), scenario === "slow" ? 2_000 : 300)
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
