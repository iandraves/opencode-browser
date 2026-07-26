export function pathToFileURL(filePath: string) {
  const normalized = filePath.replaceAll("\\", "/")
  const pathname = (normalized.startsWith("/") ? normalized : `/${normalized}`)
    .split("/")
    .map((part, index) => (index === 1 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part)))
    .join("/")
  return new URL(`file://${pathname}`)
}

export function fileURLToPath(value: string | URL) {
  const url = value instanceof URL ? value : new URL(value)
  if (url.protocol !== "file:") throw new TypeError("URL must use the file protocol")
  const pathname = decodeURIComponent(url.pathname)
  if (url.hostname && url.hostname !== "localhost") return `//${url.hostname}${pathname}`
  if (/^\/[A-Za-z]:\//.test(pathname)) return pathname.slice(1).replaceAll("/", "\\")
  return pathname
}
