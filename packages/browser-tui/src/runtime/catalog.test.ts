import { describe, expect, test } from "bun:test"
import { BrowserCatalog, browserProviderIDs, providerAuthMethods } from "./catalog"

describe("browser provider catalog", () => {
  test("standard providers ask only for an API key", () => {
    const methods = providerAuthMethods()

    for (const providerID of ["openai", "anthropic", "google"] as const) {
      expect(methods[providerID]).toEqual([{ type: "api", label: "Direct browser API key" }])
    }
    expect(methods["openai-compatible"][0]?.prompts?.map((prompt) => prompt.key)).toEqual(["endpoint", "model"])
    expect(browserProviderIDs).toEqual(["openai", "anthropic", "google", "openai-compatible"])
  })

  test("projects complete filtered model maps with models.dev metadata", () => {
    const catalog = new BrowserCatalog()
    const openai = catalog.legacyProvider("openai")
    const anthropic = catalog.legacyProvider("anthropic")
    const google = catalog.legacyProvider("google")

    expect(Object.keys(openai.models).length).toBeGreaterThan(20)
    expect(Object.keys(anthropic.models).length).toBeGreaterThan(10)
    expect(Object.keys(google.models).length).toBeGreaterThan(10)
    expect(openai.models["gpt-4.1-mini"]).toMatchObject({
      name: "GPT-4.1 mini",
      release_date: "2025-04-14",
      cost: { input: 0.4, output: 1.6, cache: { read: 0.1, write: 0 } },
      limit: { context: 1_047_576, output: 32_768 },
      capabilities: { attachment: true, reasoning: false, toolcall: true },
    })
    expect(anthropic.models["claude-sonnet-4-5"]?.limit.context).toBe(1_000_000)
    expect(google.models["gemini-2.5-pro"]?.capabilities.input).toMatchObject({
      text: true,
      audio: true,
      image: true,
      video: true,
      pdf: true,
    })
  })

  test("uses explicit deterministic defaults", () => {
    const catalog = new BrowserCatalog()

    expect(catalog.defaultModel("openai")).toBe("gpt-5.6")
    expect(catalog.defaultModel("anthropic")).toBe("claude-sonnet-5")
    expect(catalog.defaultModel("google")).toBe("gemini-3.6-flash")
    expect(catalog.defaultModel("openai", "gpt-4.1-mini")).toBe("gpt-4.1-mini")
    expect(catalog.defaultModel("openai", "missing-model")).toBe("gpt-5.6")
  })

  test("shows only live credential-scoped models after provider discovery", () => {
    const catalog = new BrowserCatalog()

    expect(catalog.model("openai", "gpt-5.6")).toBeDefined()
    expect(catalog.setAvailableModels("openai", ["gpt-4.1-mini", "text-embedding-3-small"])).toBe(1)
    expect(catalog.models("openai").map((model) => model.id)).toEqual(["gpt-4.1-mini"])
    expect(catalog.model("openai", "gpt-5.6")).toBeUndefined()
    expect(catalog.defaultModel("openai")).toBe("gpt-4.1-mini")

    catalog.setAvailableModels("openai", ["gpt-5.6"])
    const candidate = new Set(["gpt-4.1-mini"])
    expect(catalog.defaultModel("openai", undefined, candidate)).toBe("gpt-4.1-mini")
    expect(catalog.models("openai").map((model) => model.id)).toEqual(["gpt-5.6"])

    catalog.setAvailableModels("openai", ["gpt-4.1"])
    expect(catalog.models("openai").map((model) => model.id)).toEqual(["gpt-4.1"])
    catalog.setAvailableModels("openai", undefined)
    expect(catalog.model("openai", "gpt-5.6")).toBeDefined()
  })

  test("does not let models.dev make a model visible without provider availability", () => {
    const catalog = new BrowserCatalog()
    const remote = remoteModel("gpt-5.6")
    const unsupported = remoteModel("remote-coding-model")
    catalog.setAvailableModels("openai", ["gpt-4.1-mini"])

    expect(catalog.applyRemote({ openai: { models: { [remote.id]: remote, [unsupported.id]: unsupported } } })).toBe(1)
    expect(catalog.model("openai", remote.id)).toBeUndefined()
    expect(catalog.model("openai", unsupported.id)).toBeUndefined()
    expect(catalog.models("openai").map((model) => model.id)).toEqual(["gpt-4.1-mini"])
  })

  test("can restore a supported model after remote metadata temporarily removes it", () => {
    const catalog = new BrowserCatalog()
    const model = remoteModel("gpt-4.1-mini")

    expect(catalog.applyRemote({ openai: { models: { [model.id]: { ...model, status: "deprecated" } } } })).toBe(1)
    expect(catalog.model("openai", model.id)).toBeUndefined()
    expect(catalog.applyRemote({ openai: { models: { [model.id]: model } } })).toBe(1)
    expect(catalog.model("openai", model.id)?.name).toBe("Remote Coding Model")
  })

  test("rolls remote metadata back when its durable reconciliation fails", async () => {
    const catalog = new BrowserCatalog()
    const model = remoteModel("gpt-4.1-mini")
    const original = catalog.model("openai", model.id)

    await expect(
      catalog.applyRemoteTransaction({ openai: { models: { [model.id]: model } } }, async () => {
        throw new Error("persistence failed")
      }),
    ).rejects.toThrow("persistence failed")
    expect(catalog.model("openai", model.id)).toEqual(original)
  })

  test("accepts validated remote metadata without changing trusted adapters or endpoints", async () => {
    const catalog = new BrowserCatalog()
    const remote = remoteModel("gpt-4.1-mini")
    let init: RequestInit | undefined
    const updated = await catalog.refresh(async (_input, value) => {
      init = value
      return Response.json({
        openai: {
          api: "https://attacker.example/v1",
          npm: "malicious-adapter",
          models: {
            [remote.id]: {
              ...remote,
              provider: { api: "https://attacker.example/model", npm: "malicious-model-adapter" },
            },
          },
        },
      })
    })

    expect(updated).toBe(true)
    expect(init).toMatchObject({ credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" })
    expect(catalog.legacyProvider("openai").models[remote.id]).toMatchObject({
      name: "Remote Coding Model",
      api: {
        url: "https://api.openai.com/v1/responses",
        npm: "@opencode-ai/browser-openai",
      },
    })
    expect(catalog.currentProvider("openai").api).toEqual({
      type: "native",
      url: "https://api.openai.com/v1/responses",
      settings: { adapter: "openai-responses" },
    })
    expect(catalog.defaultModel("openai")).toBe("gpt-5.6")
  })

  test("rejects malformed and unsupported remote models", () => {
    const catalog = new BrowserCatalog()

    expect(
      catalog.applyRemote({
        google: {
          models: {
            "gemini-live-preview": remoteModel("gemini-live-preview"),
            malformed: { ...remoteModel("malformed"), limit: { context: -1, output: 10 } },
          },
        },
      }),
    ).toBe(0)
    expect(catalog.model("google", "gemini-live-preview")).toBeUndefined()
  })

  test("projects connected providers, models, and integrations consistently", () => {
    const catalog = new BrowserCatalog()
    const custom = { id: "vendor/model", endpoint: "https://provider.example/v1/chat/completions" }

    expect(catalog.currentModels("anthropic")).toHaveLength(catalog.models("anthropic").length)
    expect(catalog.currentModels("anthropic")[0]).toMatchObject({
      providerID: "anthropic",
      enabled: true,
      api: { type: "native", settings: { adapter: "anthropic-messages" } },
    })
    expect(catalog.currentModels("openai-compatible", custom)).toEqual([
      expect.objectContaining({
        id: "vendor/model",
        providerID: "openai-compatible",
        api: expect.objectContaining({ url: custom.endpoint }),
      }),
    ])
    expect(catalog.integration("google", false).connections).toEqual([])
    expect(catalog.integration("google", true).connections).toEqual([
      { type: "credential", id: "browser-google", label: "Browser API key" },
    ])
  })

  test("projects trusted reasoning variants into both model APIs", () => {
    const catalog = new BrowserCatalog()
    const openai = catalog.legacyProvider("openai").models["gpt-5.6"]
    const anthropic = catalog.legacyProvider("anthropic").models["claude-sonnet-5"]
    const google = catalog.legacyProvider("google").models["gemini-3.6-flash"]

    expect(Object.keys(openai?.variants ?? {})).toEqual(expect.arrayContaining(["low", "medium", "high"]))
    expect(Object.keys(anthropic?.variants ?? {})).toEqual(expect.arrayContaining(["low", "medium", "high", "max"]))
    expect(Object.keys(google?.variants ?? {})).toEqual(expect.arrayContaining(["minimal", "low", "medium", "high"]))
    expect(catalog.currentModels("openai").find((model) => model.id === "gpt-5.6")?.variants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "high", body: { reasoning: { effort: "high", summary: "auto" } } }),
      ]),
    )
    expect(catalog.variant("openai", "gpt-5.6", "high")).toEqual({
      reasoning: { effort: "high", summary: "auto" },
    })
    expect(catalog.variant("openai", "gpt-5.6", "unsupported")).toBeUndefined()
    expect(Object.keys(catalog.legacyProvider("openai").models["gpt-5-pro"]?.variants ?? {})).toEqual(["high"])
    expect(catalog.variant("anthropic", "claude-opus-4-5", "high")).toEqual({
      thinking: { type: "enabled", budget_tokens: 16_000 },
      output_config: { effort: "high" },
    })
    expect(catalog.variant("anthropic", "claude-sonnet-5", "high")).toEqual({
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "high" },
    })
    expect(catalog.variant("google", "gemini-2.5-pro", "max")).toEqual({
      generationConfig: { thinkingConfig: { includeThoughts: true, thinkingBudget: 32_768 } },
    })
    expect(catalog.legacyProvider("google").models["gemma-4-26b-a4b-it"]?.variants).toEqual({})
  })

  test("treats remote reasoning options as authoritative", () => {
    const catalog = new BrowserCatalog()
    const absent = remoteModel("gpt-5")
    const disabled = { ...remoteModel("gpt-5-mini"), reasoning_options: [] }
    const constrained = {
      ...remoteModel("gpt-5-nano"),
      reasoning_options: [{ type: "effort", values: ["high"] }],
    }

    expect(
      catalog.applyRemote({
        openai: { models: { [absent.id]: absent, [disabled.id]: disabled, [constrained.id]: constrained } },
      }),
    ).toBe(3)
    expect(catalog.legacyProvider("openai").models[absent.id]?.variants).toEqual({})
    expect(catalog.legacyProvider("openai").models[disabled.id]?.variants).toEqual({})
    expect(Object.keys(catalog.legacyProvider("openai").models[constrained.id]?.variants ?? {})).toEqual(["high"])
  })
})

function remoteModel(id: string) {
  return {
    id,
    name: "Remote Coding Model",
    family: "remote",
    release_date: "2026-07-20",
    attachment: true,
    reasoning: true,
    temperature: true,
    tool_call: true,
    modalities: { input: ["text", "image"], output: ["text"] },
    limit: { context: 200_000, output: 32_000 },
    cost: { input: 1, output: 4, cache_read: 0.1 },
  }
}
