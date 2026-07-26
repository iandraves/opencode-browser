export type SyntaxToken = { text: string; scope?: string }

const keywords = new Set(
  "as async await break case catch class const continue def default delete do else enum export extends false finally fn for from function if import in instanceof interface let match module new null of package pass private protected public raise return self static struct super switch this throw true try type typeof undefined var void while with yield".split(
    " ",
  ),
)
const constants = new Set(["false", "null", "true", "undefined", "None", "True", "False", "nil"])
const hashComments = new Set(["bash", "fish", "py", "python", "rb", "ruby", "sh", "shell", "toml", "yaml", "yml"])
const slashComments = new Set([
  "c",
  "cc",
  "cpp",
  "cs",
  "css",
  "go",
  "java",
  "js",
  "jsx",
  "kt",
  "kotlin",
  "rs",
  "rust",
  "scss",
  "swift",
  "ts",
  "tsx",
  "typescript",
])

export function tokenizeCode(value: string, filetype = "text"): SyntaxToken[] {
  const language = filetype.toLowerCase().replace(/^language-/, "")
  const patterns = [
    "<!--[\\s\\S]*?-->",
    ...(slashComments.has(language) ? ["\\/\\*[\\s\\S]*?\\*\\/", "\\/\\/[^\\n]*"] : []),
    ...(hashComments.has(language) ? ["#[^\\n]*"] : []),
    '"(?:\\\\.|[^"\\\\])*"',
    "'(?:\\\\.|[^'\\\\])*'",
    "`(?:\\\\.|[^`\\\\])*`",
    "<\\/?[A-Za-z][^>]*>",
    "\\b(?:0x[\\da-fA-F]+|0b[01]+|\\d+(?:\\.\\d+)?)\\b",
    "\\b[A-Za-z_$][\\w$]*\\b",
    "[{}()[\\].,;:+\\-*/%=<>!?&|^~]+",
  ]
  const matcher = new RegExp(patterns.join("|"), "g")
  const tokens: SyntaxToken[] = []
  let index = 0
  for (const match of value.matchAll(matcher)) {
    const start = match.index
    if (start > index) tokens.push({ text: value.slice(index, start) })
    const text = match[0]
    tokens.push({ text, scope: tokenScope(text, value.slice(start + text.length), language) })
    index = start + text.length
  }
  if (index < value.length) tokens.push({ text: value.slice(index) })
  return tokens
}

function tokenScope(token: string, rest: string, language: string) {
  if (
    token.startsWith("<!--") ||
    (slashComments.has(language) && (token.startsWith("//") || token.startsWith("/*"))) ||
    (hashComments.has(language) && token.startsWith("#"))
  )
    return "comment"
  if (token.startsWith('"') || token.startsWith("'") || token.startsWith("`"))
    return /^\s*:/.test(rest) ? "property" : "string"
  if (token.startsWith("<")) return "tag"
  if (/^(?:0x[\da-f]+|0b[01]+|\d)/i.test(token)) return "number"
  if (constants.has(token)) return "constant.builtin"
  if (keywords.has(token)) return "keyword"
  if (/^[A-Z]/.test(token)) return "type"
  if (/^\s*\(/.test(rest)) return "function"
  if (/^[A-Za-z_$]/.test(token)) return "variable"
  return /[{}()[\].,;]/.test(token) ? "punctuation" : "operator"
}
