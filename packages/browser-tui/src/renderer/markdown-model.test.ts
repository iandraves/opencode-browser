import { describe, expect, test } from "bun:test"
import { markdownDisplayText, parseMarkdownLines } from "./markdown-model"
import { tokenizeCode } from "./syntax"

describe("browser Markdown model", () => {
  test("renders semantic blocks while preserving link destinations", () => {
    const source = [
      "# Heading",
      "",
      "A **strong** and *soft* [link](https://example.com).",
      "",
      "> quoted",
      "",
      "- first",
      "- [x] done",
      "",
      "```ts",
      "const answer = 42",
      "```",
    ].join("\n")
    const text = markdownDisplayText(source)
    expect(text).toContain("Heading")
    expect(text).not.toContain("# Heading")
    expect(text).toContain("link (https://example.com)")
    expect(text).toContain("│ quoted")
    expect(text).toContain("• first")
    expect(text).toContain("[x] done")
    expect(text).toContain("const answer = 42")

    const fragments = parseMarkdownLines(source).flatMap((line) => line.fragments)
    expect(fragments.find((fragment) => fragment.text === "strong")).toMatchObject({
      scope: "markup.strong",
      bold: true,
    })
    expect(fragments.find((fragment) => fragment.text.includes("https://example.com"))?.href).toBe(
      "https://example.com",
    )
    expect(fragments.some((fragment) => fragment.scope === "keyword" && fragment.text === "const")).toBe(true)
  })

  test("renders GFM tables as a grid and never interprets HTML", () => {
    const source = "| Name | Value |\n| --- | ---: |\n| one | 1 |\n\n<script>alert(1)</script>"
    const text = markdownDisplayText(source)
    expect(text).toContain("┌──────┬───────┐")
    expect(text).toContain("│ Name │ Value │")
    expect(text).toContain("├──────┼───────┤")
    expect(text).toContain("└──────┴───────┘")
    expect(text).toContain("<script>alert(1)</script>")
  })

  test("can expose the original Markdown source", () => {
    expect(markdownDisplayText("**bold**", false)).toBe("**bold**")
  })
})

describe("browser syntax tokenizer", () => {
  test("preserves source while assigning common syntax scopes", () => {
    const source = 'const answer: number = 42 // result\nconsole.log("ok")'
    const tokens = tokenizeCode(source, "typescript")
    expect(tokens.map((token) => token.text).join("")).toBe(source)
    expect(tokens).toContainEqual({ text: "const", scope: "keyword" })
    expect(tokens).toContainEqual({ text: "42", scope: "number" })
    expect(tokens).toContainEqual({ text: "// result", scope: "comment" })
    expect(tokens).toContainEqual({ text: '"ok"', scope: "string" })
  })
})
