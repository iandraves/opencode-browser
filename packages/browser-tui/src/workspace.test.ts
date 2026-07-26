import { describe, expect, test } from "bun:test"
import { createWorkspaceBundle, readTextFiles, readWorkspaceBundle } from "./workspace-import"

describe("browser workspace imports", () => {
  test("rejects too many selected files before reading them", async () => {
    let reads = 0
    const file = selectedFile("root/value.txt", 0, () => {
      reads += 1
      return new ArrayBuffer(0)
    })

    await expect(readTextFiles(Array.from({ length: 10_001 }, () => file))).rejects.toThrow("limited to 10,000 files")
    expect(reads).toBe(0)
  })

  test("stops before materializing content beyond the workspace limit", async () => {
    let reads = 0
    const files = Array.from({ length: 26 }, (_, index) =>
      selectedFile(`root/file-${index}.txt`, 2 * 1024 * 1024, () => {
        reads += 1
        return new ArrayBuffer(0)
      }),
    )

    await expect(readTextFiles(files)).rejects.toThrow("limited to 50 MiB")
    expect(reads).toBe(25)
  })

  test("rejects oversized bundles before parsing their text", async () => {
    let reads = 0
    const file = {
      size: 128 * 1024 * 1024 + 1,
      async text() {
        reads += 1
        return "{}"
      },
    } as File

    await expect(readWorkspaceBundle(file)).rejects.toThrow("limited to 128 MiB")
    expect(reads).toBe(0)
  })

  test("creates encoded bundles that remain accepted by the importer", async () => {
    const blob = createWorkspaceBundle([
      { path: "src/value.ts", content: '\uFEFFexport const value = "\\value"\n\u0001' },
      { path: "src/unicode.txt", content: "界" },
    ])
    const file = new File([blob], "workspace.json", { type: "application/json" })

    await expect(readWorkspaceBundle(file)).resolves.toEqual({
      version: 2,
      files: [
        { path: "src/value.ts", content: '\uFEFFexport const value = "\\value"\n\u0001' },
        { path: "src/unicode.txt", content: "界" },
      ],
    })
  })
})

function selectedFile(path: string, size: number, read: () => ArrayBuffer) {
  return {
    name: path.split("/").at(-1)!,
    webkitRelativePath: path,
    size,
    arrayBuffer: async () => read(),
  } as File
}
