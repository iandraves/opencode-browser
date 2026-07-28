import { describe, expect, test } from "bun:test"
import {
  findWorkspaceEntries,
  isWorkspacePathUnicode,
  listWorkspaceEntries,
  normalizeWorkspacePath,
  type WorkspaceFile,
} from "./workspace"

const files: WorkspaceFile[] = [
  { path: "README.md", content: "", updated: 1 },
  { path: "src/index.ts", content: "", updated: 1 },
  { path: "src/lib/value.ts", content: "", updated: 1 },
]

describe("browser workspace", () => {
  test("normalizes workspace-relative paths", () => {
    expect(normalizeWorkspacePath("/workspace/src\\index.ts")).toBe("src/index.ts")
    expect(normalizeWorkspacePath("./src/index.ts")).toBe("src/index.ts")
    expect(() => normalizeWorkspacePath("../secret")).toThrow("outside /workspace")
    expect(() => normalizeWorkspacePath("/etc/passwd")).toThrow("outside /workspace")
    expect(isWorkspacePathUnicode("src/é.ts")).toBe(true)
    expect(isWorkspacePathUnicode("\uFEFFleading.txt")).toBe(true)
    expect(isWorkspacePathUnicode("bad-\ud800.txt")).toBe(false)
  })

  test("finds files and derived directories", () => {
    expect(findWorkspaceEntries(files, "src")).toEqual([
      { path: "src/", type: "directory" },
      { path: "src/index.ts", type: "file" },
      { path: "src/lib/", type: "directory" },
      { path: "src/lib/value.ts", type: "file" },
    ])
  })

  test("lists direct children", () => {
    expect(listWorkspaceEntries(files, "src")).toEqual([
      { path: "src/index.ts", type: "file" },
      { path: "src/lib/", type: "directory" },
    ])
  })
})
