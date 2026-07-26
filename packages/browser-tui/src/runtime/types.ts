import type { GlobalEvent } from "@opencode-ai/sdk/v2/client"

export const protocolVersion = 1

export type WireRequest = {
  url: string
  method: string
  headers: [string, string][]
  body?: ArrayBuffer
}

export type MainMessage =
  | { version: number; type: "request"; id: string; request: WireRequest }
  | { version: number; type: "abort"; id: string }
  | { version: number; type: "dispose" }

export type WorkerMessage =
  | { version: number; type: "ready" }
  | {
      version: number
      type: "response"
      id: string
      status: number
      statusText: string
      headers: [string, string][]
      body: ArrayBuffer
    }
  | { version: number; type: "error"; id: string; name: string; message: string }
  | { version: number; type: "event"; event: GlobalEvent }
  | { version: number; type: "fatal"; message: string }
