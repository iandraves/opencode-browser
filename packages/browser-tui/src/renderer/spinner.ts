import { extend } from "@opentui/solid/components"
import { RGBA, TextRenderable, type CliRenderer } from "./core-next"

class BrowserSpinnerRenderable extends TextRenderable {
  private values = ["-", "\\", "|", "/"]
  private delay = 80
  private index = 0
  private timer: ReturnType<typeof setInterval> | undefined
  private colorValue:
    | ((frameIndex: number, charIndex: number, totalFrames: number, totalChars: number) => unknown)
    | undefined

  constructor(renderer: CliRenderer, options: Record<string, unknown> = {}) {
    super(renderer, options)
    this.frames = options.frames
    this.interval = options.interval
    this.start()
  }

  set frames(value: unknown) {
    if (Array.isArray(value) && value.every((item) => typeof item === "string") && value.length > 0) this.values = value
    this.draw()
  }

  set interval(value: unknown) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) this.delay = value
    this.start()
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
    this.element.textContent = this.values[this.index % this.values.length] ?? "-"
    if (typeof this.colorValue === "function") {
      const frame = this.values[this.index % this.values.length] ?? "-"
      const colors = Array.from(frame, (_, index) =>
        this.colorValue?.(this.index, index, this.values.length, frame.length),
      )
      this.element.replaceChildren(
        ...Array.from(frame, (character, index) => {
          const span = document.createElement("span")
          span.textContent = character
          const color = colors[index]
          if (color instanceof RGBA) {
            const [r, g, b] = color.toInts()
            span.style.color = `rgb(${r} ${g} ${b} / ${color.a})`
          }
          return span
        }),
      )
    }
    this.contentChanged()
  }

  private start() {
    if (this.timer) clearInterval(this.timer)
    this.draw()
    this.timer = setInterval(() => {
      this.index += 1
      this.draw()
    }, this.delay)
  }

  destroy() {
    if (this.timer) clearInterval(this.timer)
    super.destroy()
  }
}

export function registerSpinner() {
  extend({ spinner: BrowserSpinnerRenderable as never })
}
