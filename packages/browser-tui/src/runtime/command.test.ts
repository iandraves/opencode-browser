import { describe, expect, test } from "bun:test"
import {
  executeBrowserCommandV1,
  parseBrowserCommandRequestV1,
  parseBrowserCommandResultV1,
  type BrowserCommandExecutors,
  type BrowserCommandFile,
  type BrowserCommandRequestV1,
} from "./command"
import { createPythonHostMessage } from "./python-protocol"

const signal = () => new AbortController().signal
const textFile = (path: string, content: string): BrowserCommandFile => ({
  path,
  data: new TextEncoder().encode(content),
  binary: false,
})

describe("Browser Command v1 protocol", () => {
  test("accepts only exact structured requests", () => {
    expect(parseBrowserCommandRequestV1(pythonRequest())).toEqual(pythonRequest())
    expect(parseBrowserCommandRequestV1(ripgrepRequest())).toEqual(ripgrepRequest())

    expect(() => parseBrowserCommandRequestV1({ ...pythonRequest(), code: "print(1)" })).toThrow("unexpected fields")
    expect(() => parseBrowserCommandRequestV1({ ...pythonRequest(), command: "sh" })).toThrow("python or rg")
    expect(() => parseBrowserCommandRequestV1({ ...pythonRequest(), script: "-c" })).toThrow("requires a .py")
    expect(() => parseBrowserCommandRequestV1({ ...pythonRequest(), script: "../escape.py" })).toThrow(
      "outside /workspace",
    )
    expect(() => parseBrowserCommandRequestV1({ ...pythonRequest(), script: "bad-\ud800.py" })).toThrow(
      "invalid Unicode",
    )
    expect(() => parseBrowserCommandRequestV1({ ...ripgrepRequest(), env: { TOKEN: "secret" } })).toThrow(
      "unexpected fields",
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

  test("bounds Python arguments and ripgrep inputs", () => {
    expect(() => parseBrowserCommandRequestV1({ ...pythonRequest(), args: new Array(33).fill("x") })).toThrow(
      "at most 32",
    )
    expect(() => parseBrowserCommandRequestV1({ ...pythonRequest(), args: ["x".repeat(4097)] })).toThrow(
      "exceeds 4 KiB",
    )
    expect(() =>
      parseBrowserCommandRequestV1({ ...pythonRequest(), args: new Array(3).fill("\u0001".repeat(4000)) }),
    ).toThrow("launcher exceeds the 64 KiB")
    expect(() => parseBrowserCommandRequestV1({ ...ripgrepRequest(), pattern: "" })).toThrow("pattern is invalid")
    expect(() => parseBrowserCommandRequestV1({ ...ripgrepRequest(), pattern: "\ud800" })).toThrow(
      "invalid Unicode",
    )
    expect(parseBrowserCommandRequestV1({ ...ripgrepRequest(), pattern: "\uFEFFneedle" })).toMatchObject({
      pattern: "\uFEFFneedle",
    })
    expect(() =>
      parseBrowserCommandRequestV1({
        ...ripgrepRequest(),
        options: { ...ripgrepRequest().options, maxCount: 2001 },
      }),
    ).toThrow("between 1 and 2000")
  })

  test("validates command results before rendering them", () => {
    expect(
      parseBrowserCommandResultV1({
        version: 1,
        command: "python",
        exitCode: 0,
        stdout: "ok\n",
        stderr: "",
        truncated: false,
      }),
    ).toMatchObject({ command: "python", exitCode: 0, stdout: "ok\n" })
    expect(() =>
      parseBrowserCommandResultV1({
        version: 1,
        command: "bash",
        exitCode: 0,
        stdout: "",
        stderr: "",
        truncated: false,
      }),
    ).toThrow("invalid result")
  })
})

describe("Browser Command v1 execution", () => {
  test("runs a workspace Python file through a fixed launcher with literal argv", async () => {
    let captured: Parameters<BrowserCommandExecutors["executePython"]>[0] | undefined
    const files = [textFile("scripts/check.py", "print('script body')"), textFile("data.txt", "value")]
    const input = pythonRequest(["argument with spaces", ";", "$(ignored)", "line\nvalue"])

    const result = await executeBrowserCommandV1(
      input,
      files,
      {
        async executePython(options) {
          captured = options
          return { ok: true, exitCode: 0, stdout: "ok\n", stderr: "warning\n", truncated: false }
        },
        executeRipgrep: async () => {
          throw new Error("not called")
        },
      },
      signal(),
    )

    expect(result).toEqual({
      version: 1,
      command: "python",
      exitCode: 0,
      stdout: "ok\n",
      stderr: "warning\n",
      truncated: false,
    })
    expect(captured?.code).toContain('__opencode_file = "/workspace/scripts/check.py"')
    expect(captured?.code).toContain(
      `sys.argv.extend(${JSON.stringify(["/workspace/scripts/check.py", ...input.args])})`,
    )
    expect(captured?.code).toContain('with open("scripts/check.py", "r")')
    expect(captured?.code).toContain('if __opencode_source.startswith("\\ufeff"):')
    expect(captured?.code).toContain('exec(compile(__opencode_source, __opencode_file, "exec"), globals())')
    expect(captured?.code).not.toContain("script body")
    expect(captured?.files?.map((file) => file.path)).toEqual(["scripts/check.py", "data.txt"])
  })

  test("returns command exits for Python script and execution failures", async () => {
    let calls = 0
    const executors: BrowserCommandExecutors = {
      async executePython() {
        calls += 1
        return { ok: false, exitCode: 1, error: "traceback", stdout: "before\n", stderr: "traceback\n", truncated: false }
      },
      executeRipgrep: async () => {
        throw new Error("not called")
      },
    }
    expect(await executeBrowserCommandV1(pythonRequest(), [], executors, signal())).toMatchObject({
      exitCode: 2,
      stderr: "Python script not found: scripts/check.py",
    })
    expect(
      await executeBrowserCommandV1(
        pythonRequest(),
        [{ path: "scripts/check.py", data: new Uint8Array([0, 255]), binary: true }],
        executors,
        signal(),
      ),
    ).toMatchObject({ exitCode: 2, stderr: "Python script is not UTF-8 text: scripts/check.py" })
    expect(calls).toBe(0)

    expect(await executeBrowserCommandV1(pythonRequest(), [textFile("scripts/check.py", "raise ValueError")], executors, signal())).toEqual({
      version: 1,
      command: "python",
      exitCode: 1,
      stdout: "before\n",
      stderr: "traceback\n",
      truncated: false,
    })
  })

  test("preserves Python exit codes and tolerates flat-workspace path conflicts", async () => {
    let snapshot: string[] = []
    const result = await executeBrowserCommandV1(
      pythonRequest(),
      [textFile("scripts/check.py", "raise SystemExit(7)"), textFile("a", "one"), textFile("a/b.txt", "two")],
      {
        async executePython(options) {
          snapshot = options.files?.map((file) => file.path) ?? []
          return {
            ok: false,
            exitCode: 7,
            error: "Python exited with status 7",
            stdout: "",
            stderr: "details\n",
            truncated: false,
          }
        },
        executeRipgrep: async () => {
          throw new Error("not called")
        },
      },
      signal(),
    )

    expect(result).toMatchObject({
      exitCode: 7,
      stderr: "Python snapshot omitted 1 unsupported, conflicting, or over-limit workspace file.\ndetails\n",
    })
    expect(snapshot).toEqual(["scripts/check.py", "a"])
  })

  test("bounds valid flat workspaces to Python snapshot aggregate limits", async () => {
    let snapshot: BrowserCommandFile[] = []
    const files = [
      textFile("scripts/check.py", "pass"),
      ...Array.from({ length: 3100 }, (_, index) =>
        textFile(`${String(index).padStart(4, "0")}-${"x".repeat(690)}.txt`, ""),
      ),
    ]
    const result = await executeBrowserCommandV1(
      pythonRequest(),
      files,
      {
        async executePython(options) {
          createPythonHostMessage(options)
          snapshot = (options.files ?? []).map((file) => ({ ...file, binary: false }))
          return { ok: true, exitCode: 0, stdout: "", stderr: "warning\n", truncated: false }
        },
        executeRipgrep: async () => {
          throw new Error("not called")
        },
      },
      signal(),
    )

    expect(snapshot.length).toBeLessThan(files.length)
    expect(snapshot[0]?.path).toBe("scripts/check.py")
    expect(result.stderr).toStartWith("Python snapshot omitted ")
    expect(result.stderr).toContain(" over-limit workspace files.\nwarning\n")
  })

  test("bounds deep snapshots to Python component and directory limits", async () => {
    let snapshotLength = 0
    const deep = Array.from({ length: 1000 }, (_, index) =>
      textFile(`${String(index).padStart(4, "0")}/${`${"a/".repeat(99)}value.txt`}`, ""),
    )
    const result = await executeBrowserCommandV1(
      pythonRequest(),
      [textFile("scripts/check.py", "pass"), ...deep],
      {
        async executePython(options) {
          createPythonHostMessage(options)
          snapshotLength = options.files?.length ?? 0
          return { ok: true, exitCode: 0, stdout: "", stderr: "", truncated: false }
        },
        executeRipgrep: async () => {
          throw new Error("not called")
        },
      },
      signal(),
    )

    expect(snapshotLength).toBeLessThan(deep.length + 1)
    expect(result.stderr).toContain("unsupported, conflicting, or over-limit workspace files")
  })

  test("omits storage-admissible paths that Python cannot represent", async () => {
    let snapshot: string[] = []
    const result = await executeBrowserCommandV1(
      pythonRequest(),
      [textFile("scripts/check.py", "pass"), textFile("bad-\ud800.txt", "value")],
      {
        async executePython(options) {
          createPythonHostMessage(options)
          snapshot = options.files?.map((file) => file.path) ?? []
          return { ok: true, exitCode: 0, stdout: "", stderr: "", truncated: false }
        },
        executeRipgrep: async () => {
          throw new Error("not called")
        },
      },
      signal(),
    )

    expect(snapshot).toEqual(["scripts/check.py"])
    expect(result.stderr).toContain("Python snapshot omitted 1 unsupported, conflicting, or over-limit workspace file")
  })

  test("preserves snapshot omissions ahead of bounded script stderr", async () => {
    const result = await executeBrowserCommandV1(
      pythonRequest(),
      [textFile("scripts/check.py", "pass"), textFile("a", "one"), textFile("a/b.txt", "two")],
      {
        executePython: async () => ({
          ok: true,
          exitCode: 0,
          stdout: "",
          stderr: "x".repeat(64 * 1024),
          truncated: false,
        }),
        executeRipgrep: async () => {
          throw new Error("not called")
        },
      },
      signal(),
    )

    expect(result.stderr).toStartWith("Python snapshot omitted 1 unsupported, conflicting, or over-limit workspace file.\n")
    expect(new TextEncoder().encode(result.stderr).byteLength).toBe(64 * 1024)
    expect(result.truncated).toBe(true)
  })

  test("maps Python hard timeouts but preserves cancellation", async () => {
    const timeout = executeBrowserCommandV1(
      pythonRequest(),
      [textFile("scripts/check.py", "pass")],
      {
        executePython: async () => {
          throw new Error("Python execution exceeded the 4 second browser limit")
        },
        executeRipgrep: async () => {
          throw new Error("not called")
        },
      },
      signal(),
    )
    await expect(timeout).resolves.toMatchObject({ exitCode: 124 })

    const controller = new AbortController()
    controller.abort()
    await expect(
      executeBrowserCommandV1(
        pythonRequest(),
        [textFile("scripts/check.py", "pass")],
        {
          executePython: async () => ({ ok: true, exitCode: 0, stdout: "", stderr: "", truncated: false }),
          executeRipgrep: async () => ({ exitCode: 1, stdout: "", stderr: "", truncated: false }),
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" })
  })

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
        executePython: async () => {
          throw new Error("not called")
        },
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
      executePython: async () => {
        throw new Error("not called")
      },
      async executeRipgrep() {
        calls += 1
        return { exitCode: 1, stdout: "", stderr: "", truncated: false }
      },
    }
    expect(await executeBrowserCommandV1(ripgrepRequest(), [textFile("value.txt", "none")], executors, signal())).toMatchObject({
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
    expect(
      await executeBrowserCommandV1(
        ripgrepRequest({ paths: ["", "missing"] }),
        [textFile("value.txt", "needle")],
        executors,
        signal(),
      ),
    ).toMatchObject({ exitCode: 2, stderr: "ripgrep path not found: missing" })
    expect(calls).toBe(1)
  })

  test("omits legacy paths that WASI cannot represent", async () => {
    const result = await executeBrowserCommandV1(
      ripgrepRequest(),
      [textFile("bad-\ud800.txt", "needle"), textFile("value.txt", "needle")],
      {
        executePython: async () => {
          throw new Error("not called")
        },
        executeRipgrep: async (options) => {
          expect(options.files?.map((file) => file.path)).toEqual(["00000000/value.txt"])
          return { exitCode: 0, stdout: "./00000000/value.txt\x1F1\x1Fneedle\n", stderr: "", truncated: false }
        },
      },
      signal(),
    )

    expect(result).toMatchObject({
      stdout: "value.txt:1: needle\n",
      stderr: "ripgrep snapshot omitted 1 unsupported or over-limit workspace file.",
      truncated: true,
    })
  })

  test("bounds broad ripgrep snapshots to WASI path metadata limits", async () => {
    const files = Array.from({ length: 3100 }, (_, index) =>
      textFile(`${String(index).padStart(4, "0")}-${"x".repeat(690)}.txt`, ""),
    )
    const run = async (workspace: BrowserCommandFile[]) => {
      let selected: string[] = []
      const result = await executeBrowserCommandV1(
        ripgrepRequest(),
        workspace,
        {
          executePython: async () => {
            throw new Error("not called")
          },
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

  test("marks an incomplete ripgrep match when WASI output is truncated", async () => {
    const result = await executeBrowserCommandV1(
      ripgrepRequest(),
      [textFile("value.txt", "needle")],
      {
        executePython: async () => {
          throw new Error("not called")
        },
        executeRipgrep: async () => ({
          exitCode: 0,
          stdout: "./00000000/value.txt\x1F1\x1Fneedle\n./00000000/value.txt\x1F2",
          stderr: "",
          truncated: true,
        }),
      },
      signal(),
    )

    expect(result).toEqual({
      version: 1,
      command: "rg",
      exitCode: 0,
      stdout: "value.txt:1: needle\n[ripgrep match output truncated]\n",
      stderr: "",
      truncated: true,
    })
  })

  test("reports a sole oversized first ripgrep match", async () => {
    const result = await executeBrowserCommandV1(
      ripgrepRequest(),
      [textFile("value.txt", "needle")],
      {
        executePython: async () => {
          throw new Error("not called")
        },
        executeRipgrep: async () => ({
          exitCode: 0,
          stdout: `./00000000/value.txt\x1F1\x1F${"x".repeat(1024)}`,
          stderr: "",
          truncated: true,
        }),
      },
      signal(),
    )

    expect(result).toMatchObject({ stdout: "value.txt:1: [match text truncated]\n", truncated: true })
  })

  test("bounds output growth while restoring long workspace paths", async () => {
    const path = `${"x".repeat(1000)}.txt`
    const result = await executeBrowserCommandV1(
      ripgrepRequest(),
      [textFile(path, "needle")],
      {
        executePython: async () => {
          throw new Error("not called")
        },
        executeRipgrep: async () => ({
          exitCode: 0,
          stdout: `${Array.from({ length: 300 }, (_, index) => `./00000000/a\x1F${index + 1}\x1Fneedle`).join("\n")}\n`,
          stderr: "",
          truncated: false,
        }),
      },
      signal(),
    )

    expect(() => parseBrowserCommandResultV1(result)).not.toThrow()
    expect(result.stdout).toStartWith(`${path}:1: needle\n`)
    expect(new TextEncoder().encode(result.stdout).byteLength).toBeLessThanOrEqual(256 * 1024)
    expect(result.truncated).toBe(true)
  })
})

function pythonRequest(args: string[] = []): Extract<BrowserCommandRequestV1, { command: "python" }> {
  return { version: 1, command: "python", script: "scripts/check.py", args }
}

function ripgrepRequest(
  overrides: Partial<Extract<BrowserCommandRequestV1, { command: "rg" }>> = {},
): Extract<BrowserCommandRequestV1, { command: "rg" }> {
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
