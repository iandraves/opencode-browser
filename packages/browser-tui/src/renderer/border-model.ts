export type BorderSide = "top" | "right" | "bottom" | "left"

export type BorderCharacters = {
  topLeft: string
  topRight: string
  bottomLeft: string
  bottomRight: string
  horizontal: string
  vertical: string
}

export type BorderCell = {
  x: number
  y: number
  char: string
}

export function borderCells(width: number, height: number, sides: BorderSide[], chars: BorderCharacters, title = "") {
  const columns = Math.max(1, Math.floor(width))
  const rows = Math.max(1, Math.floor(height))
  const cells = new Map<string, BorderCell>()
  const set = (x: number, y: number, char: string) => cells.set(`${x}:${y}`, { x, y, char })
  const horizontal = chars.horizontal || " "

  if (sides.includes("top")) {
    for (let x = 0; x < columns; x += 1) set(x, 0, horizontal)
    if (sides.includes("left")) set(0, 0, chars.topLeft)
    if (sides.includes("right")) set(columns - 1, 0, chars.topRight)

    const start = sides.includes("left") ? 1 : 0
    const end = columns - (sides.includes("right") ? 1 : 0)
    Array.from(title ? `${horizontal}${title} ` : "")
      .slice(0, Math.max(0, end - start))
      .forEach((char, index) => set(start + index, 0, char))
  }

  if (sides.includes("left")) {
    for (let y = sides.includes("top") ? 1 : 0; y < rows - (sides.includes("bottom") ? 1 : 0); y += 1)
      set(0, y, chars.vertical)
  }
  if (sides.includes("right")) {
    for (let y = sides.includes("top") ? 1 : 0; y < rows - (sides.includes("bottom") ? 1 : 0); y += 1)
      set(columns - 1, y, chars.vertical)
  }

  // OpenTUI paints the bottom edge last, including when top and bottom share one row.
  if (sides.includes("bottom")) {
    for (let x = 0; x < columns; x += 1) set(x, rows - 1, horizontal)
    if (sides.includes("left")) set(0, rows - 1, chars.bottomLeft)
    if (sides.includes("right")) set(columns - 1, rows - 1, chars.bottomRight)
  }

  return [...cells.values()]
}
