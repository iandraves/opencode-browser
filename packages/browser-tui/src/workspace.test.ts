import { describe, expect, test } from "bun:test"
import { createWorkspaceBundle, readWorkspaceBundle, readWorkspaceFiles } from "./workspace-import"

describe("browser workspace imports", () => {
  test("rejects too many selected files before reading them", async () => {
    let reads = 0
    const file = selectedFile("root/value.txt", 0, () => {
      reads += 1
      return new ArrayBuffer(0)
    })

    await expect(readWorkspaceFiles(Array.from({ length: 10_001 }, () => file))).rejects.toThrow(
      "limited to 10,000 files",
    )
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

    await expect(readWorkspaceFiles(files)).rejects.toThrow("limited to 50 MiB")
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
    const value = new TextEncoder().encode('\uFEFFexport const value = "\\value"\n\u0001')
    const arbitrary = new Uint8Array([0, 1, 2, 127, 128, 255])
    const blob = createWorkspaceBundle([
      { path: "src/value.ts", data: value },
      { path: "src/arbitrary.bin", data: arbitrary },
    ])
    const file = new File([blob], "workspace.json", { type: "application/json" })

    await expect(readWorkspaceBundle(file)).resolves.toEqual({
      version: 2,
      files: [
        { path: "src/value.ts", data: value },
        { path: "src/arbitrary.bin", data: arbitrary },
      ],
    })
  })

  test("imports binary folder files without text decoding", async () => {
    const bytes = new Uint8Array([0, 255, 1, 2])

    await expect(
      readWorkspaceFiles([selectedFile("root/image.bin", bytes.byteLength, () => bytes.slice().buffer)]),
    ).resolves.toEqual({ files: [{ path: "image.bin", data: bytes }], skipped: 0 })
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
