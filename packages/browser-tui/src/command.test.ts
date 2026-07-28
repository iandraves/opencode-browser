import { describe, expect, test } from "bun:test"
import { parseBrowserCommandLine } from "./command-line"

describe("browser command line", () => {
  test("parses Python paths and JSON-quoted literal arguments without shell semantics", () => {
    expect(parseBrowserCommandLine('python scripts/check.py "argument with spaces" "$HOME" ; rg secret')).toEqual({
      version: 1,
      command: "python",
      script: "scripts/check.py",
      args: ["argument with spaces", "$HOME", ";", "rg", "secret"],
    })
    expect(parseBrowserCommandLine('python scripts/check.py "line\\nvalue"')).toMatchObject({
      args: ["line\nvalue"],
    })
  })

  test("parses only the approved ripgrep option vocabulary", () => {
    expect(parseBrowserCommandLine("rg -S -F -w -m 12 needle src test")).toEqual({
      version: 1,
      command: "rg",
      pattern: "needle",
      paths: ["src", "test"],
      options: {
        caseMode: "smart",
        fixedStrings: true,
        wordRegexp: true,
        lineRegexp: false,
        maxCount: 12,
      },
    })
    expect(parseBrowserCommandLine('rg -- "-leading-pattern" .')).toMatchObject({
      pattern: "-leading-pattern",
      paths: [""],
    })
  })

  test("rejects shell-like or ambiguous command grammar", () => {
    expect(() => parseBrowserCommandLine("bash -lc whoami")).toThrow("python or rg")
    expect(() => parseBrowserCommandLine("python -c print(1)")).toThrow("requires a .py")
    expect(() => parseBrowserCommandLine("rg --pre helper needle")).toThrow("Unsupported ripgrep flag")
    expect(() => parseBrowserCommandLine("rg -iF needle")).toThrow("Unsupported ripgrep flag")
    expect(() => parseBrowserCommandLine("rg -i -S needle")).toThrow("cannot be repeated or combined")
    expect(() => parseBrowserCommandLine("rg -w -x needle")).toThrow("cannot combine or repeat")
    expect(() => parseBrowserCommandLine('python scripts/check.py "unterminated')).toThrow("unterminated")
    expect(() => parseBrowserCommandLine('python scripts/check.py "quoted"suffix')).toThrow("separated by whitespace")
    expect(() => parseBrowserCommandLine("python scripts/check.py\nrg secret")).toThrow("line breaks")
  })
})
