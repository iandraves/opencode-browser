const maximumDisplayLines = 4000

export function safeCommandOutputText(value: string) {
  const safe = value
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, (character) =>
      `\\x${character.charCodeAt(0).toString(16).padStart(2, "0")}`,
    )
  const lines = safe.split("\n")
  if (lines.length <= maximumDisplayLines) return safe
  return `${lines.slice(0, maximumDisplayLines).join("\n")}\n... display limited to ${maximumDisplayLines.toLocaleString("en-US")} lines ...`
}
