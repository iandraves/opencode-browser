import { describe, expect, test } from "bun:test"
import { discoverProviderModels, ProviderModelDiscoveryError } from "./provider-models"

describe("provider model discovery", () => {
  test("loads OpenAI models with the connected credential and confined request options", async () => {
    let request: { url: string; init?: RequestInit } | undefined
    const models = await discoverProviderModels("openai", "openai-secret", {
      fetch: async (input, init) => {
        request = { url: String(input), init }
        return Response.json({
          object: "list",
          data: [
            { id: "gpt-4.1-mini", object: "model" },
            { id: "text-embedding-3-small", object: "model" },
          ],
        })
      },
    })

    expect(models).toEqual(["gpt-4.1-mini", "text-embedding-3-small"])
    expect(request?.url).toBe("https://api.openai.com/v1/models")
    expect(request?.init).toMatchObject({
      method: "GET",
      mode: "cors",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: { Accept: "application/json", Authorization: "Bearer openai-secret" },
    })
  })

  test("follows Anthropic cursor pagination with direct-browser headers", async () => {
    const requests: { url: string; headers: Record<string, string> }[] = []
    const models = await discoverProviderModels("anthropic", "anthropic-secret", {
      fetch: async (input, init) => {
        requests.push({ url: String(input), headers: init?.headers as Record<string, string> })
        const page = new URL(String(input)).searchParams.get("after_id")
        return Response.json(
          page
            ? { data: [{ id: "claude-haiku-4-5" }], has_more: false, last_id: "claude-haiku-4-5" }
            : { data: [{ id: "claude-sonnet-4-6" }], has_more: true, last_id: "claude-sonnet-4-6" },
        )
      },
    })

    expect(models).toEqual(["claude-sonnet-4-6", "claude-haiku-4-5"])
    expect(requests).toHaveLength(2)
    expect(new URL(requests[0]!.url).searchParams.get("limit")).toBe("1000")
    expect(new URL(requests[1]!.url).searchParams.get("after_id")).toBe("claude-sonnet-4-6")
    expect(requests[0]?.headers).toMatchObject({
      "x-api-key": "anthropic-secret",
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    })
  })

  test("keeps only Gemini models that advertise generateContent and follows page tokens", async () => {
    const requests: string[] = []
    const models = await discoverProviderModels("google", "google-secret", {
      fetch: async (input, init) => {
        requests.push(String(input))
        expect(init?.headers).toMatchObject({ "x-goog-api-key": "google-secret" })
        const page = new URL(String(input)).searchParams.get("pageToken")
        return Response.json(
          page
            ? { models: [{ name: "models/gemini-2.5-pro", supportedGenerationMethods: ["generateContent"] }] }
            : {
                models: [
                  { name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] },
                  { name: "models/embedding-001", supportedGenerationMethods: ["embedContent"] },
                ],
                nextPageToken: "next-page",
              },
        )
      },
    })

    expect(models).toEqual(["gemini-2.5-flash", "gemini-2.5-pro"])
    expect(new URL(requests[1]!).searchParams.get("pageToken")).toBe("next-page")
  })

  test("rejects provider errors and malformed responses instead of exposing the static catalog", async () => {
    await expect(
      discoverProviderModels("openai", "invalid", {
        fetch: async () => Response.json({ error: { message: "invalid key" } }, { status: 401 }),
      }),
    ).rejects.toMatchObject({
      name: "ProviderModelDiscoveryError",
      providerID: "openai",
      status: 401,
      message: expect.stringContaining("OpenAI model verification failed (401)"),
    } satisfies Partial<ProviderModelDiscoveryError>)

    await expect(
      discoverProviderModels("google", "key", {
        fetch: async () => Response.json({ models: [{ name: "models/gemini", supportedGenerationMethods: "all" }] }),
      }),
    ).rejects.toThrow("Google Gemini returned invalid generation methods")
  })
})
