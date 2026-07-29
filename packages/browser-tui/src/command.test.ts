import { describe, expect, test } from "bun:test"
import { parseBrowserCommandLine } from "./command-line"

describe("browser command line", () => {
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

  test("rejects removed runtimes and shell-like or ambiguous grammar", () => {
    expect(() => parseBrowserCommandLine("python scripts/check.py")).toThrow("must be rg")
    expect(() => parseBrowserCommandLine("bash -lc whoami")).toThrow("must be rg")
    expect(() => parseBrowserCommandLine("rg --pre helper needle")).toThrow("Unsupported ripgrep flag")
    expect(() => parseBrowserCommandLine("rg -iF needle")).toThrow("Unsupported ripgrep flag")
    expect(() => parseBrowserCommandLine("rg -i -S needle")).toThrow("cannot be repeated or combined")
    expect(() => parseBrowserCommandLine("rg -w -x needle")).toThrow("cannot combine or repeat")
    expect(() => parseBrowserCommandLine('rg "unterminated')).toThrow("unterminated")
    expect(() => parseBrowserCommandLine('rg "quoted"suffix')).toThrow("separated by whitespace")
    expect(() => parseBrowserCommandLine("rg needle\nrg secret")).toThrow("line breaks")
  })
})
