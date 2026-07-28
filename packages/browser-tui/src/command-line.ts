import { parseBrowserCommandRequestV1, type BrowserCommandRequestV1 } from "./runtime/command"

export function parseBrowserCommandLine(value: string): BrowserCommandRequestV1 {
  const tokens = commandTokens(value)
  if (!tokens.length) throw new Error("Enter python or rg followed by its arguments")
  if (tokens[0] === "python")
    return parseBrowserCommandRequestV1({ version: 1, command: "python", script: tokens[1], args: tokens.slice(2) })
  if (tokens[0] === "rg") return ripgrepRequest(tokens.slice(1))
  throw new Error("Browser command must be python or rg")
}

function ripgrepRequest(tokens: string[]) {
  let caseMode: "sensitive" | "insensitive" | "smart" = "sensitive"
  let caseFlag = false
  let fixedStrings = false
  let wordRegexp = false
  let lineRegexp = false
  let maxCount: number | null = null
  let lineNumber = false
  let index = 0
  let options = true
  while (index < tokens.length && options) {
    const token = tokens[index]!
    if (token === "--") {
      options = false
      index += 1
      break
    }
    if (!token.startsWith("-") || token === "-") break
    if (["-i", "--ignore-case", "-s", "--case-sensitive", "-S", "--smart-case"].includes(token)) {
      if (caseFlag) throw new Error("ripgrep case flags cannot be repeated or combined")
      caseFlag = true
      caseMode =
        token === "-i" || token === "--ignore-case"
          ? "insensitive"
          : token === "-S" || token === "--smart-case"
            ? "smart"
            : "sensitive"
      index += 1
      continue
    }
    if (token === "-F" || token === "--fixed-strings") {
      if (fixedStrings) throw new Error("ripgrep fixed-string flag cannot be repeated")
      fixedStrings = true
      index += 1
      continue
    }
    if (token === "-w" || token === "--word-regexp") {
      if (wordRegexp || lineRegexp) throw new Error("ripgrep cannot combine or repeat word and line matching")
      wordRegexp = true
      index += 1
      continue
    }
    if (token === "-x" || token === "--line-regexp") {
      if (lineRegexp || wordRegexp) throw new Error("ripgrep cannot combine or repeat word and line matching")
      lineRegexp = true
      index += 1
      continue
    }
    if (token === "-n" || token === "--line-number") {
      if (lineNumber) throw new Error("ripgrep line-number flag cannot be repeated")
      lineNumber = true
      index += 1
      continue
    }
    if (token === "-m" || token === "--max-count") {
      if (maxCount !== null) throw new Error("ripgrep max-count flag cannot be repeated")
      const count = tokens[index + 1]
      if (!count || !/^[1-9][0-9]*$/.test(count) || Number(count) > 2000)
        throw new Error("ripgrep max count must be between 1 and 2000")
      maxCount = Number(count)
      index += 2
      continue
    }
    throw new Error(`Unsupported ripgrep flag: ${token}`)
  }
  const pattern = tokens[index]
  if (pattern === undefined) throw new Error("ripgrep requires a pattern")
  return parseBrowserCommandRequestV1({
    version: 1,
    command: "rg",
    pattern,
    paths: tokens.slice(index + 1),
    options: { caseMode, fixedStrings, wordRegexp, lineRegexp, maxCount },
  })
}

function commandTokens(value: string) {
  if (new TextEncoder().encode(value).byteLength > 32 * 1024) throw new Error("Browser command line exceeds 32 KiB")
  if (/[\r\n\0]/.test(value)) throw new Error("Browser command line cannot contain line breaks or null bytes")
  const tokens: string[] = []
  let index = 0
  while (index < value.length) {
    while (value[index] === " " || value[index] === "\t") index += 1
    if (index >= value.length) break
    if (value[index] === '"') {
      const start = index
      let escaped = false
      index += 1
      while (index < value.length) {
        const character = value[index]!
        if (!escaped && character === '"') break
        escaped = !escaped && character === "\\"
        if (character !== "\\") escaped = false
        index += 1
      }
      if (index >= value.length) throw new Error("Browser command contains an unterminated quoted token")
      const encoded = value.slice(start, index + 1)
      let token
      try {
        token = JSON.parse(encoded)
      } catch {
        throw new Error("Browser command contains an invalid quoted token")
      }
      if (typeof token !== "string") throw new Error("Browser command contains an invalid quoted token")
      index += 1
      if (index < value.length && value[index] !== " " && value[index] !== "\t")
        throw new Error("Quoted browser command tokens must be separated by whitespace")
      tokens.push(token)
      continue
    }
    const start = index
    while (index < value.length && value[index] !== " " && value[index] !== "\t") index += 1
    const token = value.slice(start, index)
    if (token.includes('"')) throw new Error("Double quotes must wrap a complete browser command token")
    tokens.push(token)
  }
  return tokens
}
