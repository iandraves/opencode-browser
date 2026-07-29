import { describe, expect, test } from "bun:test"
import {
  browserAgents,
  browserTools,
  browserToolsForAgent,
  BrowserToolError,
  executeBrowserTool,
  findBrowserAgent,
  globMatches,
} from "./tools"
import { createWasiHostMessage } from "./wasi-protocol"
import { normalizeWorkspacePath, type WorkspaceFile } from "./workspace"

function workspace(initial: WorkspaceFile[] = []) {
  let files = structuredClone(initial)
  let saves = 0
  return {
    workspaceFiles: () => files,
    workspaceFilesBytes: () =>
      files.map((file) => ({ path: file.path, data: new TextEncoder().encode(file.content), updated: file.updated })),
    workspaceFileInfos: () =>
      files.map((file) => ({
        path: file.path,
        updated: file.updated,
        size: new TextEncoder().encode(file.content).byteLength,
        binary: file.content.includes("\0"),
      })),
    workspaceFileInfo(filePath: string) {
      const path = normalizeWorkspacePath(filePath)
      const file = files.find((item) => item.path === path)
      if (!file) return
      return {
        path: file.path,
        updated: file.updated,
        size: new TextEncoder().encode(file.content).byteLength,
        binary: file.content.includes("\0"),
      }
    },
    workspaceFile(filePath: string) {
      const path = normalizeWorkspacePath(filePath)
      const file = files.find((item) => item.path === path)
      if (file?.content.includes("\0")) throw new Error(`Binary workspace file cannot be read as text: ${path}`)
      return file
    },
    readWorkspaceFileBytes(filePath: string) {
      const path = normalizeWorkspacePath(filePath)
      const file = files.find((item) => item.path === path)
      return file ? new TextEncoder().encode(file.content) : undefined
    },
    writeWorkspaceFile(filePath: string, content: string) {
      const path = normalizeWorkspacePath(filePath)
      if (content.includes("\0")) throw new Error(`Binary workspace file cannot be read as text: ${path}`)
      const file = { path, content, updated: Date.now() }
      files = [...files.filter((item) => item.path !== path), file]
      return file
    },
    deleteWorkspaceFile(filePath: string) {
      const path = normalizeWorkspacePath(filePath)
      const found = files.some((file) => file.path === path)
      files = files.filter((file) => file.path !== path)
      return found
    },
    async commitWorkspaceMutation<T>(mutation: () => T, signal?: AbortSignal) {
      const before = structuredClone(files)
      try {
        if (signal?.aborted) throw new DOMException("The operation was aborted", "AbortError")
        const result = mutation()
        if (signal?.aborted) throw new DOMException("The operation was aborted", "AbortError")
        saves += 1
        return result
      } catch (error) {
        files = before
        throw error
      }
    },
    async save() {
      saves += 1
    },
    saveCount: () => saves,
  }
}

describe("browser agents", () => {
  test("exposes visible native Build and Plan agents in order", () => {
    expect(browserAgents.map((agent) => agent.name)).toEqual(["build", "plan"])
    expect(browserAgents.every((agent) => agent.mode === "primary" && agent.native && !agent.hidden)).toBe(true)
  })

  test("rejects unknown requested agent names", () => {
    expect(findBrowserAgent("build")?.name).toBe("build")
    expect(findBrowserAgent("plan")?.name).toBe("plan")
    expect(findBrowserAgent("unknown")).toBeUndefined()
  })

  test("advertises only read-only tools to Plan", () => {
    expect(
      browserToolsForAgent("plan")
        .map((tool) => tool.name)
        .toSorted(),
    ).toEqual(["execute", "glob", "grep", "list", "python", "read", "websearch"])
    expect(browserToolsForAgent("build")).toEqual(browserTools)
  })

  test("uses deterministic browser permissions without interactive asks", () => {
    expect(browserAgents.flatMap((agent) => agent.permission).some((rule) => rule.action === "ask")).toBe(false)
    expect(browserAgents.find((agent) => agent.name === "build")?.permission).toContainEqual({
      permission: "websearch",
      pattern: "*",
      action: "allow",
    })
  })
})

describe("browser tools", () => {
  test("does not advertise a generic command tool to models", () => {
    expect(browserTools.some((tool) => tool.name === "command")).toBe(false)
  })

  test("writes, edits, and reads workspace files", async () => {
    const store = workspace()
    const wrote = await executeBrowserTool(store, "build", "write", {
      filePath: "src/value.ts",
      content: "export const value = 1\n",
    })
    const edited = await executeBrowserTool(store, "build", "edit", {
      filePath: "src/value.ts",
      oldString: "= 1",
      newString: "= 2",
    })
    const result = await executeBrowserTool(store, "build", "read", { filePath: "/workspace/src/value.ts" })
    expect(wrote.metadata).toEqual({ diagnostics: {} })
    expect(edited.metadata.diagnostics).toEqual({})
    expect(store.workspaceFile("src/value.ts")?.content).toBe("export const value = 2\n")
    expect(result.output).toBe("1: export const value = 2\n2: ")
  })

  test("describes readable writes and execute as orchestration", () => {
    const write = browserTools.find((tool) => tool.name === "write")!
    const execute = browserTools.find((tool) => tool.name === "execute")!
    const properties = write.inputSchema.properties as Record<string, Record<string, unknown>>

    expect(properties.content?.description).toContain("conventional human-readable line breaks and indentation")
    expect(properties.content?.description).toContain("do not minify")
    expect(execute.description).toContain("multi-step orchestration or transformation")
    expect(execute.description).toContain("Prefer a direct leaf tool")
  })

  test("advertises bounded web search and rejects malformed calls before network access", async () => {
    const websearch = browserTools.find((tool) => tool.name === "websearch")!
    expect(websearch.inputSchema).toMatchObject({
      required: ["query"],
      additionalProperties: false,
      properties: { query: { maxLength: 500 }, numResults: { maximum: 10 } },
    })
    await expect(executeBrowserTool(workspace(), "plan", "websearch", { query: " " })).rejects.toThrow("non-empty")
  })

  test("advertises bounded isolated MicroPython", () => {
    const python = browserTools.find((tool) => tool.name === "python")!
    expect(python.description).toContain("read-only snapshot")
    expect(python.description).toContain("network access")
    expect(python.inputSchema).toMatchObject({
      required: ["code"],
      additionalProperties: false,
      properties: { code: { maxLength: 65_536 } },
    })
  })

  test("persists supplied write content without formatting it", async () => {
    const store = workspace()
    const content = '<style>.card{color:red}</style><div class="card">value</div>'

    await executeBrowserTool(store, "build", "write", { filePath: "index.html", content })

    expect(store.workspaceFile("index.html")?.content).toBe(content)
  })

  test("rejects NUL content before a text write mutates storage", async () => {
    const store = workspace()

    await expect(
      executeBrowserTool(store, "build", "write", { filePath: "asset.bin", content: "before\0after" }),
    ).rejects.toThrow("cannot be read as text")
    expect(store.workspaceFileInfo("asset.bin")).toBeUndefined()
  })

  test("rejects lone UTF-16 surrogates before a text write mutates storage", async () => {
    const store = workspace()

    await expect(
      executeBrowserTool(store, "build", "write", { filePath: "invalid.txt", content: "before\ud800after" }),
    ).rejects.toThrow("lone UTF-16 surrogate")
    expect(store.workspaceFileInfo("invalid.txt")).toBeUndefined()
  })

  test("globs and searches with ripgrep WASI", async () => {
    const store = workspace([
      { path: "src/a.ts", content: "const needle = 1", updated: 1 },
      { path: "src/b.tsx", content: "const other = 2", updated: 1 },
      { path: "README.md", content: "needle", updated: 1 },
    ])
    const glob = await executeBrowserTool(store, "build", "glob", { pattern: "src/*.ts" })
    const recursive = await executeBrowserTool(store, "build", "glob", { pattern: "**/*.md" })
    const grep = await executeBrowserTool(
      store,
      "build",
      "grep",
      { pattern: "need(le|ful)", include: "**/*.ts" },
      undefined,
      undefined,
      undefined,
      async (options) => {
        expect(options.module).toBe("ripgrep")
        expect(options.args).toContain("need(le|ful)")
        expect(options.args).toContain("**/*.ts")
        expect(options.files?.map((file) => file.path)).toEqual([
          "00000000/README.md",
          "00000001/src/a.ts",
          "00000002/src/b.tsx",
        ])
        return { exitCode: 0, stdout: "./00000001/src/a.ts\x1F1\x1Fconst needle = 1\n", stderr: "", truncated: false }
      },
    )
    expect(glob.output).toBe("src/a.ts")
    expect(recursive.output).toBe("README.md")
    expect(grep.output).toBe("src/a.ts:1: const needle = 1")
  })

  test("lists and globs binary files while text operations reject or skip them", async () => {
    const store = workspace([
      { path: "asset.bin", content: "needle\0bytes", updated: 1 },
      { path: "bad-\ud800.txt", content: "needle", updated: 1 },
      { path: "notes.txt", content: "needle", updated: 1 },
    ])

    expect((await executeBrowserTool(store, "build", "list", {})).output).toContain("asset.bin")
    expect((await executeBrowserTool(store, "build", "glob", { pattern: "*.bin" })).output).toBe("asset.bin")
    expect(
      (
        await executeBrowserTool(
          store,
          "build",
          "grep",
          { pattern: "needle" },
          undefined,
          undefined,
          undefined,
          async (options) => {
            expect(options.files?.map((file) => file.path)).toEqual(["00000000/notes.txt"])
            return { exitCode: 0, stdout: "./00000000/notes.txt\x1F1\x1Fneedle\n", stderr: "", truncated: false }
          },
        )
      ).output
    ).toBe("ripgrep snapshot omitted 1 unsupported or over-limit workspace file.\nnotes.txt:1: needle")
    await expect(executeBrowserTool(store, "build", "read", { filePath: "asset.bin" })).rejects.toThrow(
      "cannot be read as text",
    )
    await expect(
      executeBrowserTool(store, "build", "edit", {
        filePath: "asset.bin",
        oldString: "bytes",
        newString: "data",
      }),
    ).rejects.toThrow("cannot be read as text")
  })

  test("maps filesystem-prefix conflicts through flat guest paths", async () => {
    const store = workspace([
      { path: "a", content: "needle one", updated: 1 },
      { path: "a/b.txt", content: "needle two", updated: 1 },
    ])
    const result = await executeBrowserTool(
      store,
      "build",
      "grep",
      { pattern: "needle" },
      undefined,
      undefined,
      undefined,
      async (options) => {
        expect(options.files?.map((file) => file.path)).toEqual(["00000000/a", "00000001/a/b.txt"])
        return {
          exitCode: 0,
          stdout: "./00000000/a\x1F1\x1Fneedle one\n./00000001/a/b.txt\x1F1\x1Fneedle two\n",
          stderr: "",
          truncated: false,
        }
      },
    )
    expect(result.output).toBe("a:1: needle one\na/b.txt:1: needle two")
  })

  test("marks character-bounded ripgrep output as truncated", async () => {
    const result = await executeBrowserTool(
      workspace([{ path: "large.txt", content: "needle", updated: 1 }]),
      "build",
      "grep",
      { pattern: "needle" },
      undefined,
      undefined,
      undefined,
      async () => ({
        exitCode: 0,
        stdout: `${Array.from({ length: 1500 }, (_, index) => `./00000000/large.txt\x1F${index + 1}\x1F${"x".repeat(100)}`).join("\n")}\n`,
        stderr: "",
        truncated: false,
      }),
    )
    expect(result.output).toContain("... output truncated ...")
    expect(result.metadata).toMatchObject({ matches: 1500, truncated: true })
  })

  test("bounds broad model ripgrep snapshots to guest path limits", async () => {
    const files = Array.from({ length: 3100 }, (_, index) => ({
      path: `${String(index).padStart(4, "0")}-${"x".repeat(690)}.txt`,
      content: "",
      updated: 1,
    }))
    const run = async (input: WorkspaceFile[]) => {
      let selected: string[] = []
      const result = await executeBrowserTool(
        workspace(input),
        "build",
        "grep",
        { pattern: "needle" },
        undefined,
        undefined,
        undefined,
        async (options) => {
          selected = options.files?.map((file) => file.path) ?? []
          createWasiHostMessage(options)
          return { exitCode: 1, stdout: "", stderr: "", truncated: false }
        },
      )
      return { result, selected }
    }
    const forward = await run(files)
    const reversed = await run(files.toReversed())

    expect(forward.selected.length).toBeLessThan(files.length)
    expect(reversed.selected).toEqual(forward.selected)
    expect(forward.result.output).toContain("unsupported or over-limit workspace files")
    expect(forward.result.metadata).toMatchObject({ truncated: true })
    expect(Number(forward.result.metadata.omittedFiles)).toBeGreaterThan(0)
  })

  test("matches globstars without regex backtracking", () => {
    expect(globMatches("**/*.md", "README.md")).toBe(true)
    expect(globMatches("**/*.md", "docs/guide/README.md")).toBe(true)
    expect(globMatches("src/*.ts", "src/lib/value.ts")).toBe(false)
    expect(globMatches("file-?.txt", "file-a.txt")).toBe(true)
    expect(globMatches(`${"*a".repeat(100)}b`, "a".repeat(500))).toBe(false)
  })

  test("bounds aggregate glob work across large workspaces", async () => {
    const store = workspace(
      Array.from({ length: 41 }, (_, index) => ({
        path: `${"a".repeat(1_000)}${index}`,
        content: "",
        updated: 1,
      })),
    )

    await expect(executeBrowserTool(store, "build", "glob", { pattern: "b".repeat(500) })).rejects.toThrow(
      "use a narrower path or pattern",
    )
  })

  test("rejects edits that are ambiguous or outside the workspace", async () => {
    const store = workspace([{ path: "value.txt", content: "same same", updated: 1 }])
    await expect(
      executeBrowserTool(store, "build", "edit", {
        filePath: "value.txt",
        oldString: "same",
        newString: "next",
      }),
    ).rejects.toThrow("occurs 2 times")
    await expect(executeBrowserTool(store, "build", "write", { filePath: "../secret", content: "no" })).rejects.toThrow(
      "outside /workspace",
    )
  })

  test("rejects forged Plan mutations before changing workspace storage", async () => {
    const store = workspace([{ path: "value.txt", content: "original", updated: 1 }])

    await expect(
      executeBrowserTool(store, "plan", "write", { filePath: "value.txt", content: "written" }),
    ).rejects.toThrow("not permitted for the plan agent")
    await expect(
      executeBrowserTool(store, "plan", "edit", {
        filePath: "value.txt",
        oldString: "original",
        newString: "edited",
      }),
    ).rejects.toThrow("not permitted for the plan agent")
    await expect(executeBrowserTool(store, "plan", "delete", { filePath: "value.txt" })).rejects.toThrow(
      "not permitted for the plan agent",
    )

    expect(store.workspaceFiles()).toEqual([{ path: "value.txt", content: "original", updated: 1 }])
    expect(store.saveCount()).toBe(0)
  })

  test("allows Build mutations", async () => {
    const store = workspace()
    await executeBrowserTool(store, "build", "write", { filePath: "value.txt", content: "created" })

    expect(store.workspaceFile("value.txt")?.content).toBe("created")
    expect(store.saveCount()).toBe(1)
  })

  test("runs confined JavaScript with only the agent's permitted child tools", async () => {
    const metadata: Record<string, unknown>[] = []
    const result = await executeBrowserTool(workspace(), "plan", "execute", { code: "return 42" }, {
      signal: new AbortController().signal,
      tools: browserToolsForAgent("plan"),
      async executeJavaScript(options) {
        expect(options.code).toBe("return 42")
        expect(options.tools.map((tool) => tool.name).toSorted()).toEqual(["glob", "grep", "list", "read"])
        expect(options.tools.some((tool) => ["execute", "python", "write"].includes(tool.name))).toBe(false)
        expect(options.tools.some((tool) => tool.name === "websearch")).toBe(false)
        options.onToolCalls([{ tool: "read", status: "completed", input: { filePath: "value.txt" } }])
        return {
          ok: true,
          output: "42",
          truncated: false,
          toolCalls: [{ tool: "read", status: "completed", input: { filePath: "value.txt" } }],
        }
      },
      async runTool() {
        throw new Error("not called")
      },
      updateMetadata(value) {
        metadata.push(value)
      },
    })

    expect(result).toEqual({
      output: "42",
      title: "execute",
      metadata: { toolCalls: [{ tool: "read", status: "completed", input: { filePath: "value.txt" } }] },
    })
    expect(metadata).toEqual([
      { toolCalls: [] },
      { toolCalls: [{ tool: "read", status: "completed", input: { filePath: "value.txt" } }] },
    ])
  })

  test("runs Python over a defensive byte-exact workspace snapshot without persistence", async () => {
    const store = workspace([
      { path: "notes.txt", content: "snowman: \u2603\n", updated: 1 },
      { path: "asset.bin", content: "before\0after", updated: 2 },
      { path: "bad-\ud800.txt", content: "legacy", updated: 3 },
    ])
    const controller = new AbortController()
    const result = await executeBrowserTool(store, "plan", "python", { code: "print(open('notes.txt').read())" }, {
      signal: controller.signal,
      tools: browserToolsForAgent("plan"),
      async executeJavaScript() {
        throw new Error("not called")
      },
      async executePython(options) {
        expect(options.code).toBe("print(open('notes.txt').read())")
        expect(options.signal).toBe(controller.signal)
        expect(options.files?.map((file) => file.path)).toEqual(["asset.bin", "notes.txt"])
        expect([...options.files![0]!.data]).toEqual([...new TextEncoder().encode("before\0after")])
        expect(new TextDecoder().decode(options.files?.[1]?.data)).toBe("snowman: \u2603\n")
        options.files![0]!.data[0] = 0
        return { ok: true, exitCode: 0, stdout: "snowman: \u2603\n", stderr: "", truncated: false }
      },
      async runTool() {
        throw new Error("not called")
      },
      updateMetadata() {},
    })

    expect(result).toEqual({
      output: "Python snapshot omitted 1 unsupported, conflicting, or over-limit workspace file.\nsnowman: \u2603\n",
      title: "python",
      metadata: { runtime: "micropython", version: "1.28.0", files: 2, bytes: 25, omittedFiles: 1 },
    })
    expect(store.workspaceFile("notes.txt")?.content).toBe("snowman: \u2603\n")
    expect(store.saveCount()).toBe(0)
  })

  test("selects a conflict-free bounded snapshot for model Python", async () => {
    const result = await executeBrowserTool(
      workspace([
        { path: "a", content: "one", updated: 1 },
        { path: "a/b.txt", content: "two", updated: 1 },
      ]),
      "build",
      "python",
      { code: "pass" },
      {
        signal: new AbortController().signal,
        tools: browserTools,
        async executeJavaScript() {
          throw new Error("not called")
        },
        async executePython(options) {
          expect(options.files?.map((file) => file.path)).toEqual(["a"])
          return { ok: true, exitCode: 0, stdout: "", stderr: "", truncated: false }
        },
        async runTool() {
          throw new Error("not called")
        },
        updateMetadata() {},
      },
    )

    expect(result).toEqual({
      output: "Python snapshot omitted 1 unsupported, conflicting, or over-limit workspace file.\nPython completed without output",
      title: "python",
      metadata: { runtime: "micropython", version: "1.28.0", files: 1, bytes: 3, omittedFiles: 1 },
    })
  })

  test("preserves bounded Python failures without accepting extra input fields", async () => {
    const context = {
      signal: new AbortController().signal,
      tools: browserTools,
      async executeJavaScript() {
        throw new Error("not called")
      },
      async executePython() {
        return {
          ok: false as const,
          exitCode: 1,
          error: "Traceback: ValueError",
          stdout: "before\n",
          stderr: "Traceback: ValueError\n",
          truncated: false,
        }
      },
      async runTool() {
        throw new Error("not called")
      },
      updateMetadata() {},
    }
    const execution = executeBrowserTool(workspace(), "build", "python", { code: "raise ValueError()" }, context)

    await expect(execution).rejects.toBeInstanceOf(BrowserToolError)
    await expect(execution).rejects.toMatchObject({
      message: "stdout:\nbefore\n\nTraceback: ValueError",
      metadata: { runtime: "micropython", version: "1.28.0", files: 0, bytes: 0, error: true },
    })
    await expect(
      executeBrowserTool(workspace(), "build", "python", { code: "print(1)", extra: true }, context),
    ).rejects.toThrow("unexpected fields")
  })

  test("awaits durable child metadata transitions before execution advances", async () => {
    const persisted: Record<string, unknown>[] = []
    const calls = {
      running: [{ tool: "write", status: "running" as const, input: { filePath: "value.txt" } }],
      completed: [{ tool: "write", status: "completed" as const, input: { filePath: "value.txt" } }],
    }

    await executeBrowserTool(
      workspace(),
      "build",
      "execute",
      { code: "write then return" },
      {
        signal: new AbortController().signal,
        tools: browserTools,
        async executeJavaScript(options) {
          expect(persisted).toEqual([{ toolCalls: [] }])
          await options.onToolCalls(calls.running)
          expect(persisted).toEqual([{ toolCalls: [] }, { toolCalls: calls.running }])
          await options.runTool("write", { filePath: "value.txt", content: "value" }, options.signal)
          await options.onToolCalls(calls.completed)
          expect(persisted).toEqual([{ toolCalls: [] }, { toolCalls: calls.running }, { toolCalls: calls.completed }])
          return { ok: true, output: "complete", truncated: false, toolCalls: calls.completed }
        },
        async runTool() {
          expect(persisted.at(-1)).toEqual({ toolCalls: calls.running })
          return { output: "written", title: "value.txt", metadata: {} }
        },
        async updateMetadata(metadata) {
          await Promise.resolve()
          persisted.push(structuredClone(metadata))
        },
      },
    )
  })

  test("preserves confined execution diagnostics and child call state", async () => {
    const calls = [{ tool: "read", status: "error" as const, input: { filePath: "missing.txt" } }]
    const execution = executeBrowserTool(workspace(), "build", "execute", { code: "bad()" }, {
      signal: new AbortController().signal,
      tools: browserTools,
      async executeJavaScript() {
        return { ok: false, error: "Unknown identifier 'bad'", truncated: false, toolCalls: calls }
      },
      async runTool() {
        throw new Error("not called")
      },
      updateMetadata() {},
    })

    await expect(execution).rejects.toBeInstanceOf(BrowserToolError)
    await expect(execution).rejects.toMatchObject({
      message: "Unknown identifier 'bad'",
      metadata: { error: true, toolCalls: calls },
    })
  })

  test("does not restore tools disabled for an individual execution", async () => {
    const available = browserTools.filter((tool) => ["read", "execute"].includes(tool.name))
    await executeBrowserTool(workspace(), "build", "execute", { code: "return null" }, {
      signal: new AbortController().signal,
      tools: available,
      async executeJavaScript(options) {
        expect(options.tools.map((tool) => tool.name)).toEqual(["read"])
        return { ok: true, output: "null", truncated: false, toolCalls: [] }
      },
      async runTool() {
        throw new Error("not called")
      },
      updateMetadata() {},
    })
  })
})
