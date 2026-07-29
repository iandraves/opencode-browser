import { describe, expect, test } from "bun:test"
import {
  executeBrowserCommandV1,
  parseBrowserCommandRequestV1,
  parseBrowserCommandResultV1,
  type BrowserCommandExecutors,
  type BrowserCommandFile,
  type BrowserCommandRequestV1,
} from "./command"

const signal = () => new AbortController().signal
const textFile = (path: string, content: string): BrowserCommandFile => ({
  path,
  data: new TextEncoder().encode(content),
  binary: false,
})

describe("Browser Command v1 protocol", () => {
  test("accepts only exact structured ripgrep requests", () => {
    expect(parseBrowserCommandRequestV1(ripgrepRequest())).toEqual(ripgrepRequest())
    expect(() => parseBrowserCommandRequestV1({ ...ripgrepRequest(), env: { TOKEN: "secret" } })).toThrow(
      "unexpected fields",
    )
    expect(() => parseBrowserCommandRequestV1({ version: 1, command: "python", script: "check.py", args: [] })).toThrow(
      "must be rg",
    )
    expect(() => parseBrowserCommandRequestV1({ ...ripgrepRequest(), command: "sh" })).toThrow("must be rg")
    expect(() => parseBrowserCommandRequestV1({ ...ripgrepRequest(), paths: ["../escape"] })).toThrow(
      "outside /workspace",
    )
    expect(() =>
      parseBrowserCommandRequestV1({
        ...ripgrepRequest(),
        options: { ...ripgrepRequest().options, wordRegexp: true, lineRegexp: true },
      }),
    ).toThrow("cannot combine word and line")
    expect(() =>
      parseBrowserCommandRequestV1({
        ...ripgrepRequest(),
        options: { ...ripgrepRequest().options, caseMode: ["insensitive"] },
      }),
    ).toThrow("case mode is invalid")
  })

  test("bounds ripgrep inputs and command results", () => {
    expect(() => parseBrowserCommandRequestV1({ ...ripgrepRequest(), pattern: "" })).toThrow("pattern is invalid")
    expect(() => parseBrowserCommandRequestV1({ ...ripgrepRequest(), pattern: "\ud800" })).toThrow("invalid Unicode")
    expect(parseBrowserCommandRequestV1({ ...ripgrepRequest(), pattern: "\uFEFFneedle" })).toMatchObject({
      pattern: "\uFEFFneedle",
    })
    expect(() =>
      parseBrowserCommandRequestV1({ ...ripgrepRequest(), paths: Array.from({ length: 17 }, () => "src") }),
    ).toThrow("at most 16")
    expect(() =>
      parseBrowserCommandRequestV1({
        ...ripgrepRequest(),
        options: { ...ripgrepRequest().options, maxCount: 2001 },
      }),
    ).toThrow("between 1 and 2000")

    expect(
      parseBrowserCommandResultV1({
        version: 1,
        command: "rg",
        exitCode: 0,
        stdout: "ok\n",
        stderr: "",
        truncated: false,
      }),
    ).toMatchObject({ command: "rg", exitCode: 0, stdout: "ok\n" })
    expect(() =>
      parseBrowserCommandResultV1({
        version: 1,
        command: "python",
        exitCode: 0,
        stdout: "",
        stderr: "",
        truncated: false,
      }),
    ).toThrow("invalid result")
    expect(() =>
      parseBrowserCommandResultV1({
        version: 1,
        command: "rg",
        exitCode: 0,
        stdout: "x".repeat(256 * 1024 + 1),
        stderr: "",
        truncated: false,
      }),
    ).toThrow("oversized output")
  })
})

describe("Browser Command v1 execution", () => {
  test("constructs canonical networkless ripgrep arguments over selected text files", async () => {
    let captured: Parameters<BrowserCommandExecutors["executeRipgrep"]>[0] | undefined
    const input = ripgrepRequest({
      paths: ["src"],
      options: {
        caseMode: "smart",
        fixedStrings: true,
        wordRegexp: true,
        lineRegexp: false,
        maxCount: 12,
      },
    })
    const result = await executeBrowserCommandV1(
      input,
      [
        textFile("src/a.ts", "Needle"),
        { path: "src/image.bin", data: new Uint8Array([0, 255]), binary: true },
        textFile("other.txt", "Needle"),
      ],
      {
        async executeRipgrep(options) {
          captured = options
          return { exitCode: 0, stdout: "./00000000/src/a.ts\x1F1\x1FNeedle\n", stderr: "", truncated: false }
        },
      },
      signal(),
    )

    expect(result).toEqual({
      version: 1,
      command: "rg",
      exitCode: 0,
      stdout: "src/a.ts:1: Needle\n",
      stderr: "",
      truncated: false,
    })
    expect(captured?.module).toBe("ripgrep")
    expect(captured?.env).toBeUndefined()
    expect(captured?.args).toEqual([
      "--no-config",
      "--hidden",
      "--no-ignore",
      "--threads=1",
      "--line-number",
      "--with-filename",
      "--no-heading",
      "--color=never",
      "--field-match-separator",
      "\\x1F",
      "--smart-case",
      "--fixed-strings",
      "--word-regexp",
      "--max-count",
      "12",
      "--",
      "needle",
      ".",
    ])
    expect(captured?.files?.map((file) => file.path)).toEqual(["00000000/src/a.ts"])
  })

  test("preserves ripgrep exit semantics and rejects missing paths before execution", async () => {
    let calls = 0
    const executors: BrowserCommandExecutors = {
      async executeRipgrep() {
        calls += 1
        return { exitCode: 1, stdout: "", stderr: "", truncated: false }
      },
    }
    expect(
      await executeBrowserCommandV1(ripgrepRequest(), [textFile("value.txt", "none")], executors, signal()),
    ).toMatchObject({
      exitCode: 1,
      stdout: "",
    })
    expect(
      await executeBrowserCommandV1(
        ripgrepRequest({ paths: ["missing"] }),
        [textFile("value.txt", "needle")],
        executors,
        signal(),
      ),
    ).toMatchObject({ exitCode: 2, stderr: "ripgrep path not found: missing" })
    expect(calls).toBe(1)
  })

  test("omits unsupported paths and bounds broad WASI snapshots deterministically", async () => {
    const legacy = await executeBrowserCommandV1(
      ripgrepRequest(),
      [textFile("bad-\ud800.txt", "needle"), textFile("value.txt", "needle")],
      {
        executeRipgrep: async (options) => {
          expect(options.files?.map((file) => file.path)).toEqual(["00000000/value.txt"])
          return { exitCode: 0, stdout: "./00000000/value.txt\x1F1\x1Fneedle\n", stderr: "", truncated: false }
        },
      },
      signal(),
    )
    expect(legacy).toMatchObject({
      stdout: "value.txt:1: needle\n",
      stderr: "ripgrep snapshot omitted 1 unsupported or over-limit workspace file.",
      truncated: true,
    })

    const files = Array.from({ length: 3100 }, (_, index) =>
      textFile(`${String(index).padStart(4, "0")}-${"x".repeat(690)}.txt`, ""),
    )
    const run = async (workspace: BrowserCommandFile[]) => {
      let selected: string[] = []
      const result = await executeBrowserCommandV1(
        ripgrepRequest(),
        workspace,
        {
          executeRipgrep: async (options) => {
            selected = options.files?.map((file) => file.path) ?? []
            return { exitCode: 1, stdout: "", stderr: "", truncated: false }
          },
        },
        signal(),
      )
      return { result, selected }
    }
    const forward = await run(files)
    const reversed = await run(files.toReversed())
    expect(forward.selected.length).toBeLessThan(files.length)
    expect(reversed.selected).toEqual(forward.selected)
    expect(forward.result.stderr).toContain("unsupported or over-limit workspace files")
    expect(forward.result.truncated).toBe(true)
  })

  test("marks incomplete and oversized ripgrep matches", async () => {
    const partial = await executeBrowserCommandV1(
      ripgrepRequest(),
      [textFile("value.txt", "needle")],
      {
        executeRipgrep: async () => ({
          exitCode: 0,
          stdout: "./00000000/value.txt\x1F1\x1Fneedle\n./00000000/value.txt\x1F2",
          stderr: "",
          truncated: true,
        }),
      },
      signal(),
    )
    expect(partial).toEqual({
      version: 1,
      command: "rg",
      exitCode: 0,
      stdout: "value.txt:1: needle\n[ripgrep match output truncated]\n",
      stderr: "",
      truncated: true,
    })

    const oversized = await executeBrowserCommandV1(
      ripgrepRequest(),
      [textFile("value.txt", "needle")],
      {
        executeRipgrep: async () => ({
          exitCode: 0,
          stdout: `./00000000/value.txt\x1F1\x1F${"x".repeat(1024)}`,
          stderr: "",
          truncated: true,
        }),
      },
      signal(),
    )
    expect(oversized).toMatchObject({ stdout: "value.txt:1: [match text truncated]\n", truncated: true })
  })

  test("bounds restored output and maps timeouts while preserving cancellation", async () => {
    const path = `${"x".repeat(1000)}.txt`
    const bounded = await executeBrowserCommandV1(
      ripgrepRequest(),
      [textFile(path, "needle")],
      {
        executeRipgrep: async () => ({
          exitCode: 0,
          stdout: `${Array.from({ length: 300 }, (_, index) => `./00000000/a\x1F${index + 1}\x1Fneedle`).join("\n")}\n`,
          stderr: "",
          truncated: false,
        }),
      },
      signal(),
    )
    expect(() => parseBrowserCommandResultV1(bounded)).not.toThrow()
    expect(bounded.stdout).toStartWith(`${path}:1: needle\n`)
    expect(new TextEncoder().encode(bounded.stdout).byteLength).toBeLessThanOrEqual(256 * 1024)
    expect(bounded.truncated).toBe(true)

    await expect(
      executeBrowserCommandV1(
        ripgrepRequest(),
        [textFile("value.txt", "needle")],
        {
          executeRipgrep: async () => Promise.reject(new Error("WASI execution exceeded the 15 second browser limit")),
        },
        signal(),
      ),
    ).resolves.toMatchObject({ exitCode: 124 })

    const controller = new AbortController()
    controller.abort()
    await expect(
      executeBrowserCommandV1(
        ripgrepRequest(),
        [textFile("value.txt", "needle")],
        { executeRipgrep: async () => ({ exitCode: 1, stdout: "", stderr: "", truncated: false }) },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" })
  })
})

function ripgrepRequest(overrides: Partial<BrowserCommandRequestV1> = {}): BrowserCommandRequestV1 {
  return {
    version: 1,
    command: "rg",
    pattern: "needle",
    paths: [],
    options: {
      caseMode: "sensitive",
      fixedStrings: false,
      wordRegexp: false,
      lineRegexp: false,
      maxCount: null,
    },
    ...overrides,
  }
}
