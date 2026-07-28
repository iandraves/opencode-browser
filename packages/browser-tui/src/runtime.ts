import type { GlobalEvent } from "@opencode-ai/sdk/v2/client"
import type { EventSource } from "@opencode-ai/tui/context/sdk"
import RuntimeWorkerUrl from "./runtime/runtime.worker.ts?worker&url"
import {
  parseBrowserCommandResultV1,
  type BrowserCommandRequestV1,
  type BrowserCommandResultV1,
} from "./runtime/command"
import { protocolVersion, type MainMessage, type WorkerMessage } from "./runtime/types"

export const directory = "/workspace"

const worker = new Worker(RuntimeWorkerUrl, { type: "module", name: "opencode-browser-runtime" })
const pending = new Map<
  string,
  {
    resolve(response: Response): void
    reject(error: Error): void
    abort(): void
  }
>()
const subscribers = new Set<(event: GlobalEvent) => void>()
let requestSequence = 0
let terminalError: Error | undefined
let readyResolve: () => void
let readyReject: (error: Error) => void
const ready = new Promise<void>((resolve, reject) => {
  readyResolve = resolve
  readyReject = reject
})

worker.addEventListener("message", (event: MessageEvent<WorkerMessage>) => {
  const message = event.data
  if (message.version !== protocolVersion) return
  if (message.type === "ready") {
    document.documentElement.dataset.opencodeRuntime = "ready"
    readyResolve()
    return
  }
  if (message.type === "event") {
    for (const subscriber of subscribers) subscriber(message.event)
    return
  }
  if (message.type === "fatal") {
    const error = new Error(message.message)
    document.documentElement.dataset.opencodeRuntime = "failed"
    terminalError = error
    readyReject(error)
    for (const request of pending.values()) request.reject(error)
    pending.clear()
    return
  }
  if (message.type === "response") {
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id)
    request.abort()
    request.resolve(
      new Response(message.body, {
        status: message.status,
        statusText: message.statusText,
        headers: message.headers,
      }),
    )
    return
  }
  if (message.type === "error") {
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id)
    request.abort()
    request.reject(
      message.name === "AbortError" ? new DOMException(message.message, "AbortError") : new Error(message.message),
    )
  }
})

worker.addEventListener("error", (event) => {
  const error = new Error(event.message || "The OpenCode browser worker crashed")
  document.documentElement.dataset.opencodeRuntime = "failed"
  terminalError = error
  readyReject(error)
  for (const request of pending.values()) request.reject(error)
  pending.clear()
})

export const events: EventSource = {
  async subscribe(handler) {
    await ready
    subscribers.add(handler)
    return () => subscribers.delete(handler)
  },
}

export const runtimeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init)
  await ready
  if (terminalError) throw terminalError
  const id = `request-${++requestSequence}`
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer()
  const message: MainMessage = {
    version: protocolVersion,
    type: "request",
    id,
    request: {
      url: request.url,
      method: request.method,
      headers: [...request.headers.entries()],
      body,
    },
  }

  return new Promise<Response>((resolve, reject) => {
    if (request.signal.aborted) {
      reject(new DOMException("The request was aborted", "AbortError"))
      return
    }
    const onAbort = () => {
      worker.postMessage({ version: protocolVersion, type: "abort", id } satisfies MainMessage)
      pending.delete(id)
      reject(new DOMException("The request was aborted", "AbortError"))
    }
    request.signal.addEventListener("abort", onAbort, { once: true })
    pending.set(id, {
      resolve,
      reject,
      abort: () => request.signal.removeEventListener("abort", onAbort),
    })
    worker.postMessage(message, body ? [body] : [])
  })
}) as typeof fetch

export async function runBrowserCommandV1(
  input: BrowserCommandRequestV1,
  signal?: AbortSignal,
): Promise<BrowserCommandResultV1> {
  const response = await runtimeFetch("https://opencode.browser/browser/command", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
    signal,
  })
  const value = await response.json().catch(() => undefined)
  if (!response.ok) {
    const detail = value && typeof value === "object" && "message" in value ? String(value.message) : ""
    throw new Error(detail || `Browser command failed (${response.status})`)
  }
  return parseBrowserCommandResultV1(value)
}

window.addEventListener(
  "pagehide",
  (event) => {
    if (event.persisted) return
    worker.postMessage({ version: protocolVersion, type: "dispose" } satisfies MainMessage)
  },
  { once: true },
)
