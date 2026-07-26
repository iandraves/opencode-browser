import { createBrowserRenderer } from "./core-next"

export async function createTestRenderer(options: { width?: number; height?: number } = {}) {
  const container = document.createElement("div")
  container.style.width = `${options.width ?? 80}ch`
  container.style.height = `calc(${options.height ?? 24} * var(--opencode-cell-height, 18px))`
  document.body.append(container)
  const renderer = createBrowserRenderer(container)
  return {
    renderer,
    async renderOnce() {
      renderer.flush()
      await renderer.idle()
    },
    captureCharFrame() {
      return container.textContent ?? ""
    },
  }
}
