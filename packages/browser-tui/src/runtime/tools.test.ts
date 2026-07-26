import { describe, expect, test } from "bun:test"
import {
  browserAgents,
  browserTools,
  browserToolsForAgent,
  executeBrowserTool,
  findBrowserAgent,
  globMatches,
} from "./tools"
import { normalizeWorkspacePath, type WorkspaceFile } from "./workspace"

function workspace(initial: WorkspaceFile[] = []) {
  let files = structuredClone(initial)
  let saves = 0
  return {
    workspaceFiles: () => files,
    workspaceFile(filePath: string) {
      const path = normalizeWorkspacePath(filePath)
      return files.find((file) => file.path === path)
    },
    writeWorkspaceFile(filePath: string, content: string) {
      const path = normalizeWorkspacePath(filePath)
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
    ).toEqual(["glob", "grep", "list", "read"])
    expect(browserToolsForAgent("build")).toEqual(browserTools)
  })
})

describe("browser tools", () => {
  test("writes, edits, and reads workspace files", async () => {
    const store = workspace()
    await executeBrowserTool(store, "build", "write", {
      filePath: "src/value.ts",
      content: "export const value = 1\n",
    })
    await executeBrowserTool(store, "build", "edit", {
      filePath: "src/value.ts",
      oldString: "= 1",
      newString: "= 2",
    })
    const result = await executeBrowserTool(store, "build", "read", { filePath: "/workspace/src/value.ts" })
    expect(result.output).toBe("1: export const value = 2\n2: ")
  })

  test("globs and searches literal text", async () => {
    const store = workspace([
      { path: "src/a.ts", content: "const needle = 1", updated: 1 },
      { path: "src/b.tsx", content: "const other = 2", updated: 1 },
      { path: "README.md", content: "needle", updated: 1 },
    ])
    const glob = await executeBrowserTool(store, "build", "glob", { pattern: "src/*.ts" })
    const recursive = await executeBrowserTool(store, "build", "glob", { pattern: "**/*.md" })
    const grep = await executeBrowserTool(store, "build", "grep", { pattern: "needle", include: "**/*.ts" })
    expect(glob.output).toBe("src/a.ts")
    expect(recursive.output).toBe("README.md")
    expect(grep.output).toBe("src/a.ts:1: const needle = 1")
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
})
