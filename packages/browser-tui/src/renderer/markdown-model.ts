import { Lexer, type Token, type Tokens } from "marked"
import stringWidth from "string-width"
import { tokenizeCode } from "./syntax"

export type MarkdownFragment = {
  text: string
  scope?: string
  href?: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
}

export type MarkdownLine = { fragments: MarkdownFragment[]; kind?: string }

export function parseMarkdownLines(source: string, conceal = true): MarkdownLine[] {
  if (!conceal) return source.split("\n").map((text) => ({ fragments: [{ text }] }))
  const blocks = blockLines(Lexer.lex(source, { gfm: true, breaks: false }))
  return blocks.length ? blocks : [{ fragments: [{ text: "" }] }]
}

export function markdownDisplayText(source: string, conceal = true) {
  return parseMarkdownLines(source, conceal)
    .map((line) => line.fragments.map((fragment) => fragment.text).join(""))
    .join("\n")
}

function blockLines(tokens: Token[]): MarkdownLine[] {
  const blocks = tokens.flatMap((token): MarkdownLine[][] => {
    if (token.type === "space" || token.type === "def") return []
    if (token.type === "heading") {
      const heading = token as Tokens.Heading
      return [[{ fragments: inlineFragments(heading.tokens, `markup.heading.${heading.depth}`), kind: "heading" }]]
    }
    if (token.type === "paragraph" || token.type === "text") {
      const text = token as Tokens.Paragraph | Tokens.Text
      return [splitFragments(inlineFragments(text.tokens ?? [{ type: "text", raw: text.text, text: text.text }]))]
    }
    if (token.type === "code") {
      const code = token as Tokens.Code
      return [
        code.text.split("\n").map((line: string) => ({
          fragments: tokenizeCode(line, code.lang ?? "text").map((part) => ({
            ...part,
            scope: part.scope ?? "markup.raw.block",
          })),
          kind: "code",
        })),
      ]
    }
    if (token.type === "blockquote") {
      const quote = token as Tokens.Blockquote
      return [
        blockLines(quote.tokens).map((line) => ({
          fragments: [
            { text: "│ ", scope: "markup.quote" },
            ...line.fragments.map((part) => ({ ...part, italic: true })),
          ],
          kind: "quote",
        })),
      ]
    }
    if (token.type === "list") return [listLines(token as Tokens.List)]
    if (token.type === "table") return [tableLines(token as Tokens.Table)]
    if (token.type === "hr") return [[{ fragments: [{ text: "────────────────", scope: "punctuation" }], kind: "hr" }]]
    if (token.type === "html") {
      const html = token as Tokens.HTML
      return [html.text.split("\n").map((text: string) => ({ fragments: [{ text, scope: "markup.raw" }] }))]
    }
    return [[{ fragments: [{ text: token.raw }] }]]
  })
  return blocks.flatMap((block, index) => [...(index > 0 ? [{ fragments: [{ text: "" }] }] : []), ...block])
}

function listLines(token: Tokens.List): MarkdownLine[] {
  const start = typeof token.start === "number" ? token.start : 1
  return token.items.flatMap((item, index) => {
    const marker = item.task ? (item.checked ? "[x] " : "[ ] ") : token.ordered ? `${start + index}. ` : "• "
    const markerScope = item.task ? (item.checked ? "markup.list.checked" : "markup.list.unchecked") : "markup.list"
    const text = item.task ? item.text.replace(/^\[[ xX]\]\s*/, "") : item.text
    const content = splitFragments(inlineFragments(Lexer.lexInline(text)))
    const lines: MarkdownLine[] = content.map((line, lineIndex) => ({
      fragments: [
        { text: lineIndex === 0 ? marker : " ".repeat(marker.length), scope: markerScope },
        ...line.fragments,
      ],
      kind: "list",
    }))
    const nested: MarkdownLine[] = item.tokens
      .filter((child) => child.type === "list")
      .flatMap((child) => listLines(child as Tokens.List))
      .map((line) => ({ fragments: [{ text: "  " }, ...line.fragments], kind: "list" }))
    return [...lines, ...nested]
  })
}

function tableLines(token: Tokens.Table) {
  const rows = [token.header, ...token.rows]
  const widths = token.header.map((_, column) =>
    Math.max(1, ...rows.map((row) => stringWidth(plain(inlineFragments(row[column]?.tokens ?? []))))),
  )
  const border = (left: string, middle: string, right: string) => ({
    fragments: [
      { text: `${left}${widths.map((width) => "─".repeat(width + 2)).join(middle)}${right}`, scope: "punctuation" },
    ],
    kind: "table",
  })
  const renderRow = (row: Tokens.TableCell[]): MarkdownLine => {
    const fragments: MarkdownFragment[] = [{ text: "│", scope: "punctuation" }]
    row.forEach((cell, column) => {
      const value = inlineFragments(cell.tokens)
      const padding = Math.max(0, widths[column]! - stringWidth(plain(value)))
      fragments.push({ text: " " }, ...value, { text: `${" ".repeat(padding)} │`, scope: "punctuation" })
    })
    return { fragments, kind: "table" }
  }
  return [
    border("┌", "┬", "┐"),
    renderRow(token.header),
    border("├", "┼", "┤"),
    ...token.rows.map(renderRow),
    border("└", "┴", "┘"),
  ]
}

function inlineFragments(tokens: Token[], inherited?: string): MarkdownFragment[] {
  return tokens.flatMap((token): MarkdownFragment[] => {
    if (token.type === "strong")
      return inlineFragments((token as Tokens.Strong).tokens, "markup.strong").map((part) => ({ ...part, bold: true }))
    if (token.type === "em")
      return inlineFragments((token as Tokens.Em).tokens, "markup.italic").map((part) => ({ ...part, italic: true }))
    if (token.type === "del")
      return inlineFragments((token as Tokens.Del).tokens, "markup.strikethrough").map((part) => ({
        ...part,
        strike: true,
      }))
    if (token.type === "codespan") return [{ text: (token as Tokens.Codespan).text, scope: "markup.raw.inline" }]
    if (token.type === "br") return [{ text: "\n" }]
    if (token.type === "link") {
      const link = token as Tokens.Link
      const label = inlineFragments(link.tokens, "markup.link.label").map((part) => ({
        ...part,
        href: link.href,
        underline: true,
      }))
      if (!link.href || plain(label) === link.href) return label
      return [...label, { text: ` (${link.href})`, scope: "markup.link.url", href: link.href, underline: true }]
    }
    if (token.type === "image") {
      const image = token as Tokens.Image
      return [{ text: `${image.text || "image"} (${image.href})`, scope: "markup.link.url", href: image.href }]
    }
    if (token.type === "text") {
      const text = token as Tokens.Text
      if (text.tokens?.length) return inlineFragments(text.tokens, inherited)
      return [{ text: text.text, scope: inherited }]
    }
    if (token.type === "escape" || token.type === "html")
      return [{ text: (token as Tokens.Escape | Tokens.HTML).text, scope: inherited }]
    return [{ text: token.raw, scope: inherited }]
  })
}

function splitFragments(fragments: MarkdownFragment[]) {
  const lines: MarkdownLine[] = [{ fragments: [] }]
  for (const fragment of fragments) {
    fragment.text.split("\n").forEach((text, index) => {
      if (index > 0) lines.push({ fragments: [] })
      if (text) lines.at(-1)!.fragments.push({ ...fragment, text })
    })
  }
  return lines
}

function plain(fragments: MarkdownFragment[]) {
  return fragments.map((fragment) => fragment.text).join("")
}
