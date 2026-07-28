import { extend } from "@opentui/solid/components"
import { RGBA, TextRenderable, type CliRenderer } from "./core-next"

class BrowserSpinnerRenderable extends TextRenderable {
  private values = ["-", "\\", "|", "/"]
  private delay = 80
  private index = 0
  private timer: ReturnType<typeof setInterval> | undefined
  private autoplayValue = true
  private colorValue:
    | ((frameIndex: number, charIndex: number, totalFrames: number, totalChars: number) => unknown)
    | undefined

  constructor(renderer: CliRenderer, options: Record<string, unknown> = {}) {
    super(renderer, options)
    this.frames = options.frames
    this.interval = options.interval
    this.autoplay = options.autoplay
  }

  set frames(value: unknown) {
    if (Array.isArray(value) && value.every((item) => typeof item === "string") && value.length > 0) {
      this.values = value
      this.index = 0
    }
    this.draw()
  }

  set interval(value: unknown) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) this.delay = value
    if (this.timer) this.start()
  }

  set autoplay(value: unknown) {
    this.autoplayValue = value !== false
    if (this.autoplayValue && this.visible) this.start()
    if (!this.autoplayValue) this.stop()
  }

  get autoplay() {
    return this.autoplayValue
  }

  set visible(value: boolean) {
    super.visible = value
    if (value && this.autoplayValue) this.start()
    if (!value) this.stop()
  }

  get visible() {
    return super.visible
  }

  set color(value: unknown) {
    this.colorValue =
      typeof value === "function"
        ? (value as (frameIndex: number, charIndex: number, totalFrames: number, totalChars: number) => unknown)
        : undefined
    if (!this.colorValue) Reflect.set(this, "fg", value)
    this.draw()
  }

  private draw() {
    this.index %= this.values.length
    const frame = this.values[this.index] ?? "-"
    const characters = Array.from(frame)
    const colors = characters.map((_, index) =>
      this.colorValue?.(this.index, index, this.values.length, characters.length),
    )
    this.element.replaceChildren(
      ...characters.map((character, index) => {
        const span = document.createElement("span")
        span.className = "opentui-terminal-glyph"
        span.textContent = character
        const color = colors[index]
        if (color instanceof RGBA) {
          const [r, g, b] = color.toInts()
          span.style.color = `rgb(${r} ${g} ${b} / ${color.a})`
        }
        return span
      }),
    )
    this.contentChanged()
  }

  start() {
    if (this.isDestroyed) return
    if (this.timer) clearInterval(this.timer)
    this.draw()
    this.timer = setInterval(() => {
      this.index = (this.index + 1) % this.values.length
      this.draw()
    }, this.delay)
  }

  stop() {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = undefined
  }

  destroy() {
    this.stop()
    super.destroy()
  }
}

export function registerSpinner() {
  extend({ spinner: BrowserSpinnerRenderable as never })
}
