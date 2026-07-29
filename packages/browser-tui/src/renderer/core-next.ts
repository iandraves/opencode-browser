import YogaLayout, {
  Align,
  Direction,
  Display,
  Edge,
  FlexDirection,
  Gutter,
  Justify,
  MeasureMode,
  Overflow,
  PositionType,
  Wrap,
  type Node as YogaNode,
} from "yoga-layout"
import stringWidth from "string-width"
import { borderCells, type BorderCharacters, type BorderSide } from "./border-model"
import { BrowserExtmarks, type ExtmarkSnapshot } from "./extmarks"
import { parseDiffModel, type DiffSide } from "./diff-model"
import { markdownDisplayText, parseMarkdownLines, type MarkdownFragment } from "./markdown-model"
import { tokenizeCode } from "./syntax"
import {
  displayOffsetToIndex,
  displayWidth,
  indexToDisplayOffset,
  lineColumnToDisplayOffset,
  nextDisplayOffset,
  previousDisplayOffset,
  textMutation,
} from "./text-offset"
import { RGBA, SyntaxStyle, TextAttributes, createSlotRegistry, createTextAttributes, parseColor } from "./core"

export { RGBA, SyntaxStyle, TextAttributes, createSlotRegistry, createTextAttributes, parseColor }

export type ColorInput = RGBA | string | number | undefined | null
export type BorderSides = BorderSide
export type ScrollAcceleration = { tick(): number; reset(): void }
export type EditorTraits = {
  capture?: readonly ("escape" | "navigate" | "submit" | "tab")[]
  suspend?: boolean
  status?: string
}
export type TerminalColors = {
  palette: string[]
  defaultBackground: string
  defaultForeground: string
  cursor?: string
}
export type AudioPlayOptions = Record<string, unknown>
export type AudioSound = Record<string, unknown>
export type AudioVoice = Record<string, unknown>
export type AudioErrorContext = Record<string, unknown>
export type RenderContext = CliRenderer
export type RenderableOptions<T = Renderable> = Record<string, unknown> & { id?: string }

type Listener = (...args: never[]) => unknown

class EventEmitter {
  private listeners = new Map<string, Listener[]>()

  on(event: string, listener: Listener) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener])
    return this
  }

  onInternal(event: string, listener: Listener) {
    return this.on(event, listener)
  }

  prependListener(event: string, listener: Listener) {
    this.listeners.set(event, [listener, ...(this.listeners.get(event) ?? [])])
    return this
  }

  once(event: string, listener: Listener) {
    const wrapped: Listener = (...args: never[]) => {
      this.off(event, wrapped)
      return listener(...args)
    }
    return this.on(event, wrapped)
  }

  off(event: string, listener: Listener) {
    this.listeners.set(
      event,
      (this.listeners.get(event) ?? []).filter((item) => item !== listener),
    )
    return this
  }

  offInternal(event: string, listener: Listener) {
    return this.off(event, listener)
  }

  emit(event: string, ...args: unknown[]) {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...(args as never[]))
    return this.listeners.has(event)
  }

  removeAllListeners(event?: string) {
    if (event) this.listeners.delete(event)
    if (!event) this.listeners.clear()
    return this
  }
}

function colorToCss(input: ColorInput) {
  if (input instanceof RGBA) {
    const [r, g, b] = input.toInts()
    return `rgb(${r} ${g} ${b} / ${Math.max(0, Math.min(1, input.a))})`
  }
  if (typeof input === "number") return `#${input.toString(16).padStart(6, "0")}`
  return input ?? ""
}

function applySyntaxScope(
  element: HTMLElement,
  syntaxStyle: SyntaxStyle | null | undefined,
  scope: string | undefined,
  attributes: Pick<MarkdownFragment, "bold" | "italic" | "underline" | "strike"> = {},
) {
  const style = scope ? syntaxStyle?.getStyle(scope) : undefined
  if (style?.fg) element.style.color = colorToCss(style.fg)
  if (style?.bg) element.style.backgroundColor = colorToCss(style.bg)
  if (style?.bold || attributes.bold) element.style.fontWeight = "700"
  if (style?.italic || attributes.italic) element.style.fontStyle = "italic"
  const decoration = [
    style?.underline || attributes.underline ? "underline" : "",
    attributes.strike ? "line-through" : "",
  ].filter(Boolean)
  if (decoration.length) element.style.textDecoration = decoration.join(" ")
  if (style?.dim) element.style.opacity = "0.65"
}

function safeLink(value: string | undefined) {
  if (!value) return
  try {
    const url = new URL(value, window.location.href)
    if (!["http:", "https:", "mailto:"].includes(url.protocol)) return
    return url.href
  } catch {
    return
  }
}

function numeric(value: unknown, fallback = 0) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback
}

function layoutValue(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (value === "auto") return value
  if (typeof value === "string" && /^-?\d+(?:\.\d+)?%$/.test(value)) return value as `${number}%`
}

function sizeValue(value: unknown) {
  const parsed = layoutValue(value)
  return parsed === "auto" ? undefined : parsed
}

function flexDirection(value: unknown) {
  if (value === "row") return FlexDirection.Row
  if (value === "row-reverse") return FlexDirection.RowReverse
  if (value === "column-reverse") return FlexDirection.ColumnReverse
  return FlexDirection.Column
}

function flexWrap(value: unknown) {
  if (value === "wrap") return Wrap.Wrap
  if (value === "wrap-reverse") return Wrap.WrapReverse
  return Wrap.NoWrap
}

function align(value: unknown, fallback: Align) {
  if (value === "auto") return Align.Auto
  if (value === "flex-start") return Align.FlexStart
  if (value === "center") return Align.Center
  if (value === "flex-end") return Align.FlexEnd
  if (value === "stretch") return Align.Stretch
  if (value === "baseline") return Align.Baseline
  if (value === "space-between") return Align.SpaceBetween
  if (value === "space-around") return Align.SpaceAround
  if (value === "space-evenly") return Align.SpaceEvenly
  return fallback
}

function justify(value: unknown) {
  if (value === "center") return Justify.Center
  if (value === "flex-end") return Justify.FlexEnd
  if (value === "space-between") return Justify.SpaceBetween
  if (value === "space-around") return Justify.SpaceAround
  if (value === "space-evenly") return Justify.SpaceEvenly
  return Justify.FlexStart
}

function setYogaValue(
  node: YogaNode,
  setter: (value: number | "auto" | `${number}%` | undefined) => void,
  value: unknown,
) {
  const parsed = layoutValue(value)
  if (parsed !== undefined) setter.call(node, parsed)
}

function graphemes(value: string) {
  if (typeof Intl.Segmenter !== "function") return Array.from(value)
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })
  return [...segmenter.segment(value)].map((item) => item.segment)
}

function wrapLine(value: string, width: number, mode: "none" | "char" | "word") {
  if (mode === "none" || width <= 0 || stringWidth(value) <= width) return [value]
  if (mode === "word") {
    const rows: string[] = []
    let row = ""
    for (const token of value.split(/(\s+)/)) {
      if (!token) continue
      if (stringWidth(row + token) <= width) {
        row += token
        continue
      }
      if (row.trimEnd()) rows.push(row.trimEnd())
      row = ""
      if (stringWidth(token) <= width) {
        row = token.trimStart()
        continue
      }
      const split = wrapLine(token, width, "char")
      rows.push(...split.slice(0, -1))
      row = split.at(-1) ?? ""
    }
    if (row || !rows.length) rows.push(row)
    return rows
  }
  const rows: string[] = []
  let row = ""
  let columns = 0
  for (const grapheme of graphemes(value)) {
    const next = Math.max(0, stringWidth(grapheme))
    if (columns > 0 && columns + next > width) {
      rows.push(row)
      row = ""
      columns = 0
    }
    row += grapheme
    columns += next
  }
  rows.push(row)
  return rows
}

function wrappedLines(value: string, width: number, mode: "none" | "char" | "word") {
  return value.split("\n").flatMap((line) => wrapLine(line, width, mode))
}

function textMeasurement(
  value: string,
  width: number,
  widthMode: MeasureMode,
  height: number,
  heightMode: MeasureMode,
  mode: "none" | "char" | "word",
  intrinsicHeight = false,
) {
  const intrinsic = Math.max(1, ...value.split("\n").map((line) => stringWidth(line)))
  const available = widthMode === MeasureMode.Undefined ? intrinsic : Math.max(1, Math.floor(width))
  const lines = wrappedLines(value, available, mode)
  const measuredWidth = mode === "none" ? intrinsic : Math.max(1, ...lines.map((line) => stringWidth(line)))
  const measuredHeight = Math.max(1, lines.length)
  return {
    width:
      widthMode === MeasureMode.Exactly
        ? width
        : widthMode === MeasureMode.AtMost
          ? Math.min(width, measuredWidth)
          : measuredWidth,
    height:
      heightMode === MeasureMode.Exactly
        ? height
        : heightMode === MeasureMode.AtMost && !intrinsicHeight
          ? Math.min(height, measuredHeight)
          : measuredHeight,
  }
}

function insideScrollContent(renderable: BaseRenderable) {
  let parent = renderable.parent
  while (parent) {
    if (parent.element.dataset.opentuiScrollContent === "true") return true
    parent = parent.parent
  }
  return false
}

function measureCellWidth(container: HTMLElement, fallback: number) {
  const measured = ["400", "700"].map((fontWeight) => {
    const probe = document.createElement("span")
    probe.textContent = "M0W".repeat(100)
    Object.assign(probe.style, {
      position: "fixed",
      visibility: "hidden",
      whiteSpace: "pre",
      font: "inherit",
      fontWeight,
      letterSpacing: "0",
    })
    container.append(probe)
    const width = probe.getBoundingClientRect().width / 300
    probe.remove()
    return width
  })
  const width = Math.max(...measured)
  if (!Number.isFinite(width) || width <= 0) return fallback
  return Math.round(width * 64) / 64
}

function setYogaPosition(node: YogaNode, edge: Edge, value: unknown) {
  const parsed = layoutValue(value)
  if (parsed === "auto") {
    node.setPositionAuto(edge)
    return
  }
  if (parsed !== undefined) node.setPosition(edge, parsed)
}

export const Yoga = {
  default: YogaLayout,
  Align,
  Direction,
  Display,
  Edge,
  FlexDirection,
  Gutter,
  Justify,
  MeasureMode,
  Overflow,
  PositionType,
  Wrap,
}

let renderableID = 0

export class BaseRenderable extends EventEmitter {
  protected _id: string
  parent: BaseRenderable | null = null
  protected children: BaseRenderable[] = []
  protected node: HTMLElement
  protected destroyed = false
  protected _visible = true

  constructor(options: { id?: string } = {}, node: HTMLElement = document.createElement("span")) {
    super()
    this._id = options.id ?? `renderable-${++renderableID}`
    this.node = node
    this.node.dataset.opentuiId = this._id
  }

  get id() {
    return this._id
  }

  set id(value: string) {
    this._id = value
    this.node.dataset.opentuiId = value
  }

  get element() {
    return this.node
  }

  add(value: unknown, index = this.children.length) {
    if (!(value instanceof BaseRenderable)) {
      if (value !== undefined && value !== null) this.node.append(document.createTextNode(String(value)))
      return this.children.length
    }
    value.parent?.remove(value)
    value.parent = this
    const position = Math.max(0, Math.min(index, this.children.length))
    const anchor = this.children[position]
    this.children.splice(position, 0, value)
    this.node.insertBefore(value.element, anchor?.element ?? null)
    this.requestRender()
    return position
  }

  insertBefore(value: unknown, anchor: unknown) {
    return this.add(value, anchor instanceof BaseRenderable ? this.children.indexOf(anchor) : this.children.length)
  }

  remove(child: BaseRenderable) {
    const index = this.children.indexOf(child)
    if (index === -1) return
    this.children.splice(index, 1)
    child.parent = null
    child.element.remove()
    this.requestRender()
  }

  getChildren() {
    return [...this.children]
  }

  getChildrenCount() {
    return this.children.length
  }

  getRenderable(id: string): BaseRenderable | undefined {
    return this.children.find((child) => child.id === id)
  }

  findDescendantById(id: string): BaseRenderable | undefined {
    for (const child of this.children) {
      if (child.id === id) return child
      const found = child.findDescendantById(id)
      if (found) return found
    }
  }

  requestRender() {
    if (this.parent) this.parent.requestRender()
  }

  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.parent?.remove(this)
    this.node.remove()
    this.emit(RenderableEvents.DESTROYED)
    this.removeAllListeners()
  }

  destroyRecursively() {
    for (const child of [...this.children]) child.destroyRecursively()
    this.destroy()
  }

  get isDestroyed() {
    return this.destroyed
  }

  get visible() {
    return this._visible
  }

  set visible(value: boolean) {
    this._visible = value
    this.node.style.display = value ? "" : "none"
    this.requestRender()
  }
}

function hasLayoutNode(
  value: BaseRenderable,
): value is BaseRenderable & { getLayoutNode(): YogaNode; updateFromLayout?(): void } {
  return typeof Reflect.get(value, "getLayoutNode") === "function"
}

export function isRenderable(value: unknown): value is Renderable {
  return value instanceof Renderable
}

export class Renderable extends BaseRenderable {
  protected ctxValue: CliRenderer
  protected _ctx: CliRenderer
  protected yogaNode: YogaNode
  protected _x = 0
  protected _y = 0
  protected _widthValue = 1
  protected _heightValue = 1
  protected _translateX = 0
  protected _translateY = 0
  protected _positionType: "relative" | "absolute" | "static" = "relative"
  protected _overflow: "visible" | "hidden" | "scroll" = "visible"
  protected _opacity = 1
  protected _focusable = false
  _focused = false
  protected _hasFocusedDescendant = false
  protected _live = false
  protected _flexShrink = 1
  protected onKeyDownHandler: ((event: KeyEvent) => void) | undefined
  protected onPasteHandler: ((event: PasteEvent) => void) | undefined
  protected onSizeChangeHandler: (() => void) | undefined
  protected eventHandlers = new Map<string, EventListener>()
  protected requestedWidth: unknown = "auto"
  protected requestedHeight: unknown = "auto"
  renderBefore?: (buffer: OptimizedBuffer, deltaTime: number) => void
  renderAfter?: (buffer: OptimizedBuffer, deltaTime: number) => void
  onLifecyclePass: (() => void) | null = null

  constructor(ctx: CliRenderer, options: RenderableOptions = {}, node: HTMLElement = document.createElement("div")) {
    super(options, node)
    this.ctxValue = ctx
    this._ctx = ctx
    this.yogaNode = YogaLayout.Node.create()
    this.node.classList.add("opentui-renderable")
    this.node.style.position = "absolute"
    this.renderBefore =
      typeof options.renderBefore === "function" ? (options.renderBefore as typeof this.renderBefore) : undefined
    this.renderAfter =
      typeof options.renderAfter === "function" ? (options.renderAfter as typeof this.renderAfter) : undefined
    this.applyLayoutOptions(options)
    this.applyEventOptions(options)
  }

  get ctx() {
    return this.ctxValue
  }

  getLayoutNode() {
    return this.yogaNode
  }

  get focusable() {
    return this._focusable
  }

  set focusable(value: boolean) {
    this._focusable = value
    if (value && !(this.node instanceof HTMLInputElement) && !(this.node instanceof HTMLTextAreaElement))
      this.node.tabIndex = -1
  }

  get focused() {
    return this._focused
  }

  get hasFocusedDescendant() {
    return this._hasFocusedDescendant
  }

  focus() {
    if (this.destroyed || this._focused || !this._focusable) return
    this._focused = true
    this.ctxValue.focusRenderable(this)
    this.propagateFocus(true)
    this.emit(RenderableEvents.FOCUSED)
    this.requestRender()
  }

  blur() {
    if (!this._focused) return
    this._focused = false
    this.ctxValue.blurRenderable(this)
    this.propagateFocus(false)
    this.emit(RenderableEvents.BLURRED)
    this.requestRender()
  }

  private propagateFocus(value: boolean) {
    let parent = this.parent
    while (parent instanceof Renderable) {
      parent._hasFocusedDescendant = value
      parent = parent.parent
    }
  }

  get live() {
    return this._live
  }

  set live(value: boolean) {
    if (this._live === value) return
    this._live = value
    if (value) this.ctxValue.requestLive()
    if (!value) this.ctxValue.dropLive()
  }

  get translateX() {
    return this._translateX
  }

  set translateX(value: number) {
    const next = numeric(value)
    if (next === this._translateX) return
    this._translateX = next
    this.applyPosition()
    this.requestRender()
  }

  get translateY() {
    return this._translateY
  }

  set translateY(value: number) {
    const next = numeric(value)
    if (next === this._translateY) return
    this._translateY = next
    this.applyPosition()
    this.requestRender()
  }

  get x(): number {
    return (this.parent instanceof Renderable ? this.parent.x : 0) + this._x + this._translateX
  }

  set x(value: number) {
    this.left = value
  }

  get y(): number {
    return (this.parent instanceof Renderable ? this.parent.y : 0) + this._y + this._translateY
  }

  set y(value: number) {
    this.top = value
  }

  get screenX(): number {
    return this.x
  }

  get screenY(): number {
    return this.y
  }

  get width(): number {
    return this._widthValue
  }

  set width(value: unknown) {
    const parsed = layoutValue(value)
    if (parsed === undefined) return
    this.requestedWidth = parsed
    this.yogaNode.setWidth(parsed)
    if (typeof parsed === "number" && this._flexShrink === 1) this.flexShrink = 0
    this.requestRender()
  }

  get height(): number {
    return this._heightValue
  }

  set height(value: unknown) {
    const parsed = layoutValue(value)
    if (parsed === undefined) return
    this.requestedHeight = parsed
    this.yogaNode.setHeight(parsed)
    if (typeof parsed === "number" && this._flexShrink === 1) this.flexShrink = 0
    this.requestRender()
  }

  get zIndex(): number {
    return Number(this.node.style.zIndex || 0)
  }

  set zIndex(value: unknown) {
    this.node.style.zIndex = String(numeric(value))
    this.requestRender()
  }

  set position(value: unknown) {
    this._positionType = value === "absolute" ? "absolute" : value === "static" ? "static" : "relative"
    this.yogaNode.setPositionType(
      this._positionType === "absolute"
        ? PositionType.Absolute
        : this._positionType === "static"
          ? PositionType.Static
          : PositionType.Relative,
    )
    this.requestRender()
  }

  get overflow() {
    return this._overflow
  }

  set overflow(value: unknown) {
    this._overflow = value === "hidden" ? "hidden" : value === "scroll" ? "scroll" : "visible"
    this.yogaNode.setOverflow(
      this._overflow === "hidden" ? Overflow.Hidden : this._overflow === "scroll" ? Overflow.Scroll : Overflow.Visible,
    )
    this.node.style.overflow = this._overflow === "visible" ? "visible" : "hidden"
    this.requestRender()
  }

  set top(value: unknown) {
    setYogaPosition(this.yogaNode, Edge.Top, value)
    this.requestRender()
  }

  set right(value: unknown) {
    setYogaPosition(this.yogaNode, Edge.Right, value)
    this.requestRender()
  }

  set bottom(value: unknown) {
    setYogaPosition(this.yogaNode, Edge.Bottom, value)
    this.requestRender()
  }

  set left(value: unknown) {
    setYogaPosition(this.yogaNode, Edge.Left, value)
    this.requestRender()
  }

  set minWidth(value: unknown) {
    const parsed = sizeValue(value)
    if (parsed !== undefined) this.yogaNode.setMinWidth(parsed)
    this.requestRender()
  }

  set maxWidth(value: unknown) {
    const parsed = sizeValue(value)
    if (parsed !== undefined) this.yogaNode.setMaxWidth(parsed)
    this.requestRender()
  }

  set minHeight(value: unknown) {
    const parsed = sizeValue(value)
    if (parsed !== undefined) this.yogaNode.setMinHeight(parsed)
    this.requestRender()
  }

  set maxHeight(value: unknown) {
    const parsed = sizeValue(value)
    if (parsed !== undefined) this.yogaNode.setMaxHeight(parsed)
    this.requestRender()
  }

  set flexGrow(value: unknown) {
    this.yogaNode.setFlexGrow(numeric(value))
    this.requestRender()
  }

  set flexShrink(value: unknown) {
    this._flexShrink = numeric(value, 1)
    this.yogaNode.setFlexShrink(this._flexShrink)
    this.requestRender()
  }

  set flexBasis(value: unknown) {
    const parsed = layoutValue(value)
    if (parsed !== undefined) this.yogaNode.setFlexBasis(parsed)
    this.requestRender()
  }

  set flexDirection(value: unknown) {
    this.yogaNode.setFlexDirection(flexDirection(value))
    this.requestRender()
  }

  set flexWrap(value: unknown) {
    this.yogaNode.setFlexWrap(flexWrap(value))
    this.requestRender()
  }

  set alignItems(value: unknown) {
    this.yogaNode.setAlignItems(align(value, Align.Stretch))
    this.requestRender()
  }

  set alignSelf(value: unknown) {
    this.yogaNode.setAlignSelf(align(value, Align.Auto))
    this.requestRender()
  }

  set justifyContent(value: unknown) {
    this.yogaNode.setJustifyContent(justify(value))
    this.requestRender()
  }

  set gap(value: unknown) {
    const parsed = sizeValue(value)
    if (parsed !== undefined) this.yogaNode.setGap(Gutter.All, parsed)
    this.requestRender()
  }

  set rowGap(value: unknown) {
    const parsed = sizeValue(value)
    if (parsed !== undefined) this.yogaNode.setGap(Gutter.Row, parsed)
    this.requestRender()
  }

  set columnGap(value: unknown) {
    const parsed = sizeValue(value)
    if (parsed !== undefined) this.yogaNode.setGap(Gutter.Column, parsed)
    this.requestRender()
  }

  private edgeValue(kind: "padding" | "margin", edge: Edge, value: unknown) {
    const parsed = layoutValue(value)
    if (parsed === undefined || (kind === "padding" && parsed === "auto")) return
    if (kind === "padding") this.yogaNode.setPadding(edge, parsed as number | `${number}%`)
    if (kind === "margin") this.yogaNode.setMargin(edge, parsed)
    this.requestRender()
  }

  set padding(value: unknown) {
    this.edgeValue("padding", Edge.All, value)
  }
  set paddingX(value: unknown) {
    this.edgeValue("padding", Edge.Horizontal, value)
  }
  set paddingY(value: unknown) {
    this.edgeValue("padding", Edge.Vertical, value)
  }
  set paddingTop(value: unknown) {
    this.edgeValue("padding", Edge.Top, value)
  }
  set paddingRight(value: unknown) {
    this.edgeValue("padding", Edge.Right, value)
  }
  set paddingBottom(value: unknown) {
    this.edgeValue("padding", Edge.Bottom, value)
  }
  set paddingLeft(value: unknown) {
    this.edgeValue("padding", Edge.Left, value)
  }
  set margin(value: unknown) {
    this.edgeValue("margin", Edge.All, value)
  }
  set marginX(value: unknown) {
    this.edgeValue("margin", Edge.Horizontal, value)
  }
  set marginY(value: unknown) {
    this.edgeValue("margin", Edge.Vertical, value)
  }
  set marginTop(value: unknown) {
    this.edgeValue("margin", Edge.Top, value)
  }
  get marginTop() {
    return this.yogaNode.getComputedMargin(Edge.Top)
  }
  set marginRight(value: unknown) {
    this.edgeValue("margin", Edge.Right, value)
  }
  set marginBottom(value: unknown) {
    this.edgeValue("margin", Edge.Bottom, value)
  }
  set marginLeft(value: unknown) {
    this.edgeValue("margin", Edge.Left, value)
  }

  set opacity(value: unknown) {
    this._opacity = Math.max(0, Math.min(1, numeric(value, 1)))
    this.node.style.opacity = String(this._opacity)
  }

  set selectable(value: boolean) {
    this.node.style.userSelect = value === false ? "none" : "text"
  }

  get selectable() {
    return this.node.style.userSelect !== "none"
  }

  set backgroundColor(value: ColorInput) {
    this.node.style.backgroundColor = colorToCss(value)
  }

  set bg(value: ColorInput) {
    this.backgroundColor = value
  }

  set fg(value: ColorInput) {
    this.node.style.color = colorToCss(value)
  }

  set attributes(value: number | undefined) {
    this.node.style.fontWeight = value && value & TextAttributes.BOLD ? "700" : ""
    this.node.style.fontStyle = value && value & TextAttributes.ITALIC ? "italic" : ""
    const decorations = [
      value && value & TextAttributes.UNDERLINE ? "underline" : "",
      value && value & TextAttributes.STRIKETHROUGH ? "line-through" : "",
    ].filter(Boolean)
    this.node.style.textDecoration = decorations.join(" ")
    if (value && value & TextAttributes.DIM) this.node.style.opacity = "0.65"
  }

  set onKeyDown(handler: unknown) {
    this.onKeyDownHandler = typeof handler === "function" ? (handler as (event: KeyEvent) => void) : undefined
  }

  get onKeyDown() {
    return this.onKeyDownHandler
  }

  set onPaste(handler: unknown) {
    this.onPasteHandler = typeof handler === "function" ? (handler as (event: PasteEvent) => void) : undefined
  }

  get onPaste() {
    return this.onPasteHandler
  }

  set onSizeChange(handler: unknown) {
    this.onSizeChangeHandler = typeof handler === "function" ? (handler as () => void) : undefined
  }

  get onSizeChange() {
    return this.onSizeChangeHandler
  }

  handleKeyPress(_event: KeyEvent) {
    return false
  }

  handlePaste(_event: PasteEvent) {}

  dispatchKey(event: KeyEvent) {
    this.onKeyDownHandler?.(event)
    if (!event.defaultPrevented) this.handleKeyPress(event)
  }

  dispatchPaste(event: PasteEvent) {
    this.onPasteHandler?.(event)
    if (!event.defaultPrevented) this.handlePaste(event)
  }

  add(value: unknown, index = this.children.length) {
    if (!(value instanceof BaseRenderable)) return super.add(value, index)
    const previous = value.parent
    if (previous === this) this.remove(value)
    if (previous && previous !== this) previous.remove(value)
    const position = Math.max(0, Math.min(index, this.children.length))
    const anchor = this.children[position]
    value.parent = this
    this.children.splice(position, 0, value)
    this.node.insertBefore(value.element, anchor?.element ?? null)
    if (hasLayoutNode(value)) {
      const layoutIndex = this.children.slice(0, position).filter(hasLayoutNode).length
      this.yogaNode.insertChild(value.getLayoutNode(), layoutIndex)
    }
    if (typeof Reflect.get(value, "onLifecyclePass") === "function")
      this.ctxValue.registerLifecyclePass(value as Renderable)
    this.requestRender()
    return position
  }

  remove(child: BaseRenderable) {
    const index = this.children.indexOf(child)
    if (index === -1) return
    if (hasLayoutNode(child) && child.getLayoutNode().getParent() === this.yogaNode)
      this.yogaNode.removeChild(child.getLayoutNode())
    this.children.splice(index, 1)
    child.parent = null
    child.element.remove()
    this.ctxValue.unregisterLifecyclePass(child as Renderable)
    this.requestRender()
  }

  requestRender() {
    this.ctxValue.requestRender()
  }

  updateFromLayout() {
    const layout = this.yogaNode.getComputedLayout()
    const width = Math.max(1, Math.round(layout.width))
    const height = Math.max(1, Math.round(layout.height))
    const resized = width !== this._widthValue || height !== this._heightValue
    this._x = Math.round(layout.left)
    this._y = Math.round(layout.top)
    this._widthValue = width
    this._heightValue = height
    this.applyPosition()
    this.node.style.width = `${width * this.ctxValue.cellWidth}px`
    this.node.style.height = `${height * this.ctxValue.cellHeight}px`
    if (resized) {
      this.onResize(width, height)
      this.onSizeChangeHandler?.()
      this.emit("resize")
    }
  }

  protected onResize(_width: number, _height: number) {}

  protected onUpdate(_deltaTime: number) {}

  updateLayout(deltaTime: number) {
    if (!this.visible || this.destroyed) return
    this.onUpdate(deltaTime)
    this.updateFromLayout()
    const children = this.children.filter(hasLayoutNode).toSorted((left, right) => {
      const a = left instanceof Renderable ? left.zIndex : 0
      const b = right instanceof Renderable ? right.zIndex : 0
      return a - b
    })
    for (const child of children) {
      child.updateFromLayout?.()
      if (child instanceof Renderable) child.updateLayout(deltaTime)
    }
  }

  render(_buffer: OptimizedBuffer, deltaTime: number) {
    this.renderBefore?.(_buffer, deltaTime)
    this.renderSelf(_buffer, deltaTime)
    this.renderAfter?.(_buffer, deltaTime)
  }

  protected renderSelf(_buffer: OptimizedBuffer, _deltaTime = 0) {}

  renderTree(buffer: OptimizedBuffer, deltaTime: number) {
    if (!this.visible || this.destroyed) return
    this.render(buffer, deltaTime)
    for (const child of this.children) if (child instanceof Renderable) child.renderTree(buffer, deltaTime)
  }

  destroy() {
    if (this.destroyed) return
    if (this._focused) this.blur()
    if (this._live) this.ctxValue.dropLive()
    this.ctxValue.unregisterLifecyclePass(this)
    this.yogaNode.free()
    super.destroy()
  }

  private applyPosition() {
    this.node.style.left = `${(this._x + this._translateX) * this.ctxValue.cellWidth}px`
    this.node.style.top = `${(this._y + this._translateY) * this.ctxValue.cellHeight}px`
  }

  private applyLayoutOptions(options: RenderableOptions) {
    this.requestedWidth = options.width ?? "auto"
    this.requestedHeight = options.height ?? "auto"
    const explicit = typeof options.width === "number" || typeof options.height === "number"
    this._flexShrink = typeof options.flexShrink === "number" ? options.flexShrink : explicit ? 0 : 1
    this.yogaNode.setFlexShrink(this._flexShrink)
    this.flexGrow = options.flexGrow
    this.flexDirection = options.flexDirection
    this.flexWrap = options.flexWrap
    this.alignItems = options.alignItems
    this.alignSelf = options.alignSelf
    this.justifyContent = options.justifyContent
    if (options.width !== undefined) this.width = options.width
    if (options.height !== undefined) this.height = options.height
    if (options.flexBasis !== undefined) this.flexBasis = options.flexBasis
    if (options.minWidth !== undefined) this.minWidth = options.minWidth
    if (options.maxWidth !== undefined) this.maxWidth = options.maxWidth
    if (options.minHeight !== undefined) this.minHeight = options.minHeight
    if (options.maxHeight !== undefined) this.maxHeight = options.maxHeight
    this.position = options.position
    this.overflow = options.overflow
    if (options.top !== undefined) this.top = options.top
    if (options.right !== undefined) this.right = options.right
    if (options.bottom !== undefined) this.bottom = options.bottom
    if (options.left !== undefined) this.left = options.left
    if (options.gap !== undefined) this.gap = options.gap
    if (options.rowGap !== undefined) this.rowGap = options.rowGap
    if (options.columnGap !== undefined) this.columnGap = options.columnGap
    for (const key of [
      "padding",
      "paddingX",
      "paddingY",
      "paddingTop",
      "paddingRight",
      "paddingBottom",
      "paddingLeft",
      "margin",
      "marginX",
      "marginY",
      "marginTop",
      "marginRight",
      "marginBottom",
      "marginLeft",
    ] as const) {
      if (options[key] !== undefined) Reflect.set(this, key, options[key])
    }
    this.zIndex = options.zIndex
    this.opacity = options.opacity ?? 1
    this.visible = options.visible !== false
    this.selectable = options.selectable !== false
    this.focusable = options.focusable === true
    this.live = options.live === true
  }

  private applyEventOptions(options: RenderableOptions) {
    this.onKeyDown = options.onKeyDown
    this.onPaste = options.onPaste
    this.onSizeChange = options.onSizeChange
    for (const [property, type] of [
      ["onMouse", "mousemove"],
      ["onMouseDown", "mousedown"],
      ["onMouseUp", "mouseup"],
      ["onMouseMove", "mousemove"],
      ["onMouseDrag", "mousemove"],
      ["onMouseDragEnd", "mouseup"],
      ["onMouseDrop", "drop"],
      ["onMouseOver", "mouseenter"],
      ["onMouseOut", "mouseleave"],
      ["onMouseScroll", "wheel"],
    ] as const) {
      if (options[property] !== undefined) this.setDomHandler(property, type, options[property])
    }
  }

  protected setDomHandler(name: string, type: string, handler: unknown) {
    const previous = this.eventHandlers.get(name)
    if (previous) this.node.removeEventListener(type, previous)
    if (typeof handler !== "function") {
      this.eventHandlers.delete(name)
      return
    }
    const listener: EventListener = (event) => {
      const mouse = event instanceof globalThis.MouseEvent ? new MouseEvent(this, event) : event
      Reflect.apply(handler, this, [mouse])
    }
    this.eventHandlers.set(name, listener)
    this.node.addEventListener(type, listener)
  }

  set onMouse(handler: unknown) {
    this.setDomHandler("onMouse", "mousemove", handler)
  }
  set onMouseDown(handler: unknown) {
    this.setDomHandler("onMouseDown", "mousedown", handler)
  }
  set onMouseUp(handler: unknown) {
    this.setDomHandler("onMouseUp", "mouseup", handler)
  }
  set onMouseMove(handler: unknown) {
    this.setDomHandler("onMouseMove", "mousemove", handler)
  }
  set onMouseDrag(handler: unknown) {
    this.setDomHandler("onMouseDrag", "mousemove", handler)
  }
  set onMouseDragEnd(handler: unknown) {
    this.setDomHandler("onMouseDragEnd", "mouseup", handler)
  }
  set onMouseDrop(handler: unknown) {
    this.setDomHandler("onMouseDrop", "drop", handler)
  }
  set onMouseOver(handler: unknown) {
    this.setDomHandler("onMouseOver", "mouseenter", handler)
  }
  set onMouseOut(handler: unknown) {
    this.setDomHandler("onMouseOut", "mouseleave", handler)
  }
  set onMouseScroll(handler: unknown) {
    this.setDomHandler("onMouseScroll", "wheel", handler)
  }
}

export class RootRenderable extends Renderable {
  constructor(ctx: CliRenderer, element?: HTMLElement) {
    super(ctx, { id: "root", width: ctx.width, height: ctx.height }, element ?? document.createElement("div"))
    this.node.className = "opentui-root"
    this.node.style.position = "relative"
    this.node.style.left = "0"
    this.node.style.top = "0"
  }

  resize(width: number, height: number) {
    this.requestedWidth = width
    this.requestedHeight = height
    this.yogaNode.setWidth(width)
    this.yogaNode.setHeight(height)
    this._widthValue = width
    this._heightValue = height
  }

  calculateLayout() {
    this.yogaNode.calculateLayout(this.ctxValue.width, this.ctxValue.height, Direction.LTR)
  }

  updateFromLayout() {
    this._x = 0
    this._y = 0
    this._widthValue = this.ctxValue.width
    this._heightValue = this.ctxValue.height
  }

  destroy() {
    if (this.destroyed) return
    this.yogaNode.freeRecursive()
    this.destroyed = true
    this.emit(RenderableEvents.DESTROYED)
    this.removeAllListeners()
  }
}

const borderCharacters: Record<string, Required<BorderCharacters>> = {
  single: { topLeft: "┌", topRight: "┐", bottomLeft: "└", bottomRight: "┘", horizontal: "─", vertical: "│" },
  rounded: { topLeft: "╭", topRight: "╮", bottomLeft: "╰", bottomRight: "╯", horizontal: "─", vertical: "│" },
  double: { topLeft: "╔", topRight: "╗", bottomLeft: "╚", bottomRight: "╝", horizontal: "═", vertical: "║" },
  heavy: { topLeft: "┏", topRight: "┓", bottomLeft: "┗", bottomRight: "┛", horizontal: "━", vertical: "┃" },
}

export class BoxRenderable extends Renderable {
  protected borderLayer = document.createElement("div")
  protected borderValue: boolean | BorderSides[] = false
  protected borderStyleValue = "single"
  protected borderColorValue: ColorInput
  protected customBorderCharacters: Partial<BorderCharacters> | undefined
  protected titleValue = ""

  constructor(ctx: CliRenderer, options: RenderableOptions = {}) {
    super(ctx, options)
    this.node.className = "opentui-box"
    this.borderLayer.className = "opentui-border"
    this.borderLayer.setAttribute("aria-hidden", "true")
    this.node.prepend(this.borderLayer)
    this.backgroundColor = options.backgroundColor as ColorInput
    this.borderStyle = options.borderStyle
    this.customBorderChars = options.customBorderChars as Partial<BorderCharacters> | undefined
    this.borderColor = options.borderColor as ColorInput
    this.border = (options.border as boolean | BorderSides[] | undefined) ?? false
    this.title = options.title
  }

  set border(value: unknown) {
    this.borderValue = value === true ? true : Array.isArray(value) ? (value.filter(Boolean) as BorderSides[]) : false
    const sides: BorderSides[] = this.borderValue === true ? ["top", "right", "bottom", "left"] : this.borderValue || []
    this.yogaNode.setBorder(Edge.Top, sides.includes("top") ? 1 : 0)
    this.yogaNode.setBorder(Edge.Right, sides.includes("right") ? 1 : 0)
    this.yogaNode.setBorder(Edge.Bottom, sides.includes("bottom") ? 1 : 0)
    this.yogaNode.setBorder(Edge.Left, sides.includes("left") ? 1 : 0)
    this.paintBorder()
    this.requestRender()
  }

  get border() {
    return this.borderValue
  }

  set borderColor(value: ColorInput) {
    this.borderColorValue = value
    this.borderLayer.style.color = colorToCss(value)
  }

  set focusedBorderColor(value: ColorInput) {
    if (this.focused || this.hasFocusedDescendant) this.borderColor = value
  }

  set borderStyle(value: unknown) {
    this.borderStyleValue = typeof value === "string" ? value : "single"
    this.paintBorder()
  }

  set customBorderChars(value: Partial<BorderCharacters> | undefined) {
    this.customBorderCharacters = value
    this.paintBorder()
  }

  get customBorderChars() {
    return this.customBorderCharacters
  }

  set title(value: unknown) {
    this.titleValue = String(value ?? "")
    this.paintBorder()
  }

  set titleColor(value: ColorInput) {
    this.borderLayer.dataset.titleColor = colorToCss(value)
  }

  set titleAlignment(_value: unknown) {}
  set bottomTitle(_value: unknown) {}
  set bottomTitleAlignment(_value: unknown) {}
  set shouldFill(_value: unknown) {}

  protected onResize(_width: number, _height: number) {
    this.paintBorder()
  }

  protected paintBorder() {
    if (!this.borderLayer || !this.ctxValue) return
    const sides: BorderSides[] = this.borderValue === true ? ["top", "right", "bottom", "left"] : this.borderValue || []
    if (!sides.length) {
      this.borderLayer.replaceChildren()
      return
    }
    const width = Math.max(1, this.width)
    const height = Math.max(1, this.height)
    const defaults = borderCharacters[this.borderStyleValue] ?? borderCharacters.single!
    const chars = { ...defaults, ...this.customBorderCharacters }
    const make = (text: string, x: number, y: number) => {
      const span = document.createElement("span")
      span.textContent = text
      span.className = "opentui-border-cell"
      span.dataset.column = String(x)
      span.dataset.row = String(y)
      span.style.left = `${x * this.ctxValue.cellWidth}px`
      span.style.top = `${y * this.ctxValue.cellHeight}px`
      markTerminalGlyph(span, text)
      return span
    }
    this.borderLayer.replaceChildren(
      ...borderCells(width, height, sides, chars, this.titleValue).map((cell) => make(cell.char, cell.x, cell.y)),
    )
  }
}

const terminalGlyphs = new Map([
  ["█", "full"],
  ["▀", "upper"],
  ["▄", "lower"],
])

function markTerminalGlyph(element: HTMLElement, value: string) {
  const glyph = terminalGlyphs.get(value)
  if (glyph) element.dataset.terminalGlyph = glyph
}

function appendText(element: HTMLElement, value: string) {
  const nodes: Node[] = []
  let text = ""
  const flush = () => {
    if (!text) return
    nodes.push(document.createTextNode(text))
    text = ""
  }
  Array.from(value).forEach((char) => {
    if (!terminalGlyphs.has(char)) {
      text += char
      return
    }
    flush()
    const glyph = document.createElement("span")
    glyph.className = "opentui-terminal-glyph"
    glyph.textContent = char
    markTerminalGlyph(glyph, char)
    nodes.push(glyph)
  })
  flush()
  element.append(...nodes)
}

export class TextNodeRenderable extends BaseRenderable {
  private attributeValue = 0

  constructor(options: RenderableOptions = {}) {
    super(options, document.createElement("span"))
    this.attributes = numeric(options.attributes)
    this.fg = options.fg as ColorInput
    this.bg = options.bg as ColorInput
    this.link = options.link as { url?: string } | undefined
  }

  add(value: unknown, index?: number) {
    if (value instanceof BaseRenderable) return super.add(value, index)
    appendText(this.node, String(value ?? ""))
    this.requestRender()
    return this.children.length
  }

  replace(value: unknown) {
    this.node.replaceChildren()
    appendText(this.node, String(value ?? ""))
    this.requestRender()
  }

  toChunks() {
    return [{ text: this.node.textContent ?? "", attributes: this.attributeValue }]
  }

  requestRender() {
    if (this.parent instanceof TextRenderable) this.parent.contentChanged()
    super.requestRender()
  }

  set attributes(value: number) {
    this.attributeValue = value
    this.node.style.fontWeight = value & TextAttributes.BOLD ? "700" : ""
    this.node.style.fontStyle = value & TextAttributes.ITALIC ? "italic" : ""
    this.node.style.textDecoration = [
      value & TextAttributes.UNDERLINE ? "underline" : "",
      value & TextAttributes.STRIKETHROUGH ? "line-through" : "",
    ]
      .filter(Boolean)
      .join(" ")
    if (value & TextAttributes.DIM) this.node.style.opacity = "0.65"
  }

  get attributes() {
    return this.attributeValue
  }

  set fg(value: ColorInput) {
    this.node.style.color = colorToCss(value)
  }

  set bg(value: ColorInput) {
    this.node.style.backgroundColor = colorToCss(value)
  }

  set link(value: { url?: string } | undefined) {
    if (!value?.url) {
      delete this.node.dataset.href
      return
    }
    this.node.dataset.href = value.url
    this.node.style.textDecoration = "underline"
  }
}

export class RootTextNodeRenderable extends TextNodeRenderable {
  textParent?: TextRenderable
}

export function isTextNodeRenderable(value: unknown): value is TextNodeRenderable {
  return value instanceof TextNodeRenderable
}

export class TextRenderable extends Renderable {
  protected wrapModeValue: "none" | "char" | "word" = "word"
  protected truncateValue = false

  constructor(ctx: CliRenderer, options: RenderableOptions = {}) {
    super(ctx, options)
    this.node.className = "opentui-text"
    this.yogaNode.setMeasureFunc((width, widthMode, height, heightMode) =>
      textMeasurement(
        this.plainText,
        width,
        widthMode,
        height,
        heightMode,
        this.wrapModeValue,
        insideScrollContent(this),
      ),
    )
    this.wrapMode = options.wrapMode
    this.truncate = options.truncate
    this.fg = options.fg as ColorInput
    this.bg = options.bg as ColorInput
    this.attributes = numeric(options.attributes)
    if (options.content !== undefined) this.content = options.content
    if (options.text !== undefined) this.text = options.text
  }

  get plainText() {
    return this.node.textContent ?? ""
  }

  getTextChildren() {
    return this.getChildren()
  }

  get lineInfo() {
    const lineSources = this.plainText
      .split("\n")
      .flatMap((line, index) =>
        Array.from({ length: wrapLine(line, Math.max(1, this.width), this.wrapModeValue).length }, () => index),
      )
    return { lineSources, lineCount: lineSources.length }
  }

  protected onResize(_width: number, _height: number) {
    this.emit("line-info-change")
    this.requestRender()
  }

  set content(value: unknown) {
    this.node.replaceChildren()
    if (Array.isArray(value)) appendText(this.node, value.map(String).join(""))
    else if (typeof value === "object" && value && "toString" in value) appendText(this.node, String(value))
    else appendText(this.node, String(value ?? ""))
    this.children = []
    this.contentChanged()
  }

  get content() {
    return this.plainText
  }

  set text(value: unknown) {
    this.content = value
  }

  set wrapMode(value: unknown) {
    this.wrapModeValue = value === "none" ? "none" : value === "char" ? "char" : "word"
    this.node.style.whiteSpace = this.wrapModeValue === "none" ? "pre" : "pre-wrap"
    this.node.style.overflowWrap = this.wrapModeValue === "none" ? "normal" : "anywhere"
    this.node.style.wordBreak = this.wrapModeValue === "char" ? "break-all" : "normal"
    this.contentChanged()
  }

  get wrapMode() {
    return this.wrapModeValue
  }

  set truncate(value: unknown) {
    this.truncateValue = value === true
    this.node.style.textOverflow = this.truncateValue ? "clip" : ""
    this.node.style.overflow = this.truncateValue ? "hidden" : "visible"
  }

  set selectionBg(_value: ColorInput) {}
  set selectionFg(_value: ColorInput) {}
  set tabIndicator(_value: unknown) {}
  set tabIndicatorColor(_value: ColorInput) {}

  add(value: unknown, index = this.children.length) {
    const result = super.add(value, index)
    this.contentChanged()
    return result
  }

  remove(child: BaseRenderable) {
    super.remove(child)
    this.contentChanged()
  }

  clear() {
    for (const child of [...this.children]) this.remove(child)
    this.node.textContent = ""
    this.contentChanged()
  }

  contentChanged() {
    try {
      this.yogaNode.markDirty()
    } catch {}
    this.emit("line-info-change")
    this.requestRender()
  }
}

export const InputRenderableEvents = {
  CHANGE: "change",
  INPUT: "input",
  ENTER: "enter",
} as const

type EditorSnapshot = { text: string; cursor: number; extmarks: ExtmarkSnapshot }

export class TextareaRenderable extends Renderable {
  extmarks = new BrowserExtmarks(() => this.renderMirror())
  private traitsValue: EditorTraits = {}
  private control: HTMLTextAreaElement | HTMLInputElement
  private mirror = document.createElement("div")
  private cursor = document.createElement("span")
  private cursorMeasure = document.createElement("div")
  private cursorProbe = document.createElement("span")
  private submitHandler: (() => void) | undefined
  private contentChangeHandler: (() => void) | undefined
  private cursorChangeHandler: (() => void) | undefined
  private inputControl: boolean
  private wrapModeValue: "none" | "char" | "word" = "word"
  private undoHistory: EditorSnapshot[] = []
  private redoHistory: EditorSnapshot[] = []
  private previousValue = ""
  private scrollMarginValue = 0
  private syntaxStyleValue: SyntaxStyle | null = null
  private showCursorValue = true
  private cursorColorValue: ColorInput
  private cursorStyleValue: { style: "block" | "line" | "underline"; blinking: boolean } = {
    style: "block",
    blinking: true,
  }
  editorView = {
    getTotalVirtualLineCount: () => this.virtualLines().length,
    getVirtualLineCount: () => this.virtualLines().length,
  }

  constructor(ctx: CliRenderer, options: RenderableOptions = {}, tag: "textarea" | "input" = "textarea") {
    const control = document.createElement(tag)
    super(ctx, options)
    this.control = control
    this.inputControl = tag === "input"
    this.node.className = "opentui-editor"
    this.control.className = "opentui-control opentui-editor-input"
    this.mirror.className = "opentui-editor-mirror"
    this.cursor.className = "opentui-editor-cursor"
    this.cursorMeasure.className = "opentui-editor-cursor-measure"
    this.cursorProbe.className = "opentui-editor-cursor-probe"
    this.mirror.setAttribute("aria-hidden", "true")
    this.cursor.setAttribute("aria-hidden", "true")
    this.cursorMeasure.setAttribute("aria-hidden", "true")
    this.node.append(this.mirror, this.cursorMeasure, this.control, this.cursor)
    this.focusable = true
    this.control.spellcheck = false
    this.control.autocomplete = "off"
    this.control.setAttribute("autocapitalize", "off")
    this.control.setAttribute("wrap", "off")
    this.wrapMode = options.wrapMode
    this.yogaNode.setMeasureFunc((width, widthMode, height, heightMode) =>
      textMeasurement(
        this.plainText || String(options.placeholder ?? ""),
        width,
        widthMode,
        height,
        heightMode,
        this.wrapModeValue,
        insideScrollContent(this),
      ),
    )
    this.control.addEventListener("input", () => {
      const next = this.plainText
      const mutation = textMutation(this.previousValue, next)
      this.pushUndo(this.previousValue, mutation.start)
      this.extmarks.replace(mutation.start, mutation.removed, mutation.inserted)
      this.previousValue = next
      this.changed(true)
    })
    const cursorChanged = () => this.cursorChanged()
    this.control.addEventListener("keyup", cursorChanged)
    this.control.addEventListener("click", cursorChanged)
    this.control.addEventListener("select", cursorChanged)
    this.control.addEventListener("focus", () => {
      if (!this.focused) this.focus()
      this.updateCursor()
    })
    this.control.addEventListener("blur", () => {
      this.updateCursor()
    })
    this.control.addEventListener("scroll", () => {
      this.mirror.scrollTop = this.control.scrollTop
      this.mirror.scrollLeft = this.control.scrollLeft
      this.updateCursor()
    })
    if (typeof options.initialValue === "string") this.control.value = options.initialValue
    this.previousValue = this.control.value
    this.placeholder = options.placeholder
    this.placeholderColor = options.placeholderColor as ColorInput
    this.textColor = options.textColor as ColorInput
    this.backgroundColor = options.backgroundColor as ColorInput
    this.focusedTextColor = options.focusedTextColor as ColorInput
    this.focusedBackgroundColor = options.focusedBackgroundColor as ColorInput
    this.cursorColor = options.cursorColor as ColorInput
    this.showCursor = options.showCursor
    this.cursorStyle = options.cursorStyle
    this.onSubmit = options.onSubmit as (() => void) | undefined
    this.onContentChange = options.onContentChange as (() => void) | undefined
    this.onCursorChange = options.onCursorChange as (() => void) | undefined
    this.syntaxStyle = (options.syntaxStyle as SyntaxStyle | null | undefined) ?? null
    this.renderMirror()
  }

  get plainText() {
    return this.control.value
  }

  set value(value: unknown) {
    this.setText(String(value ?? ""))
  }

  get value() {
    return this.control.value
  }

  set initialValue(value: string) {
    if (!this.plainText) this.setText(value)
  }

  set placeholder(value: unknown) {
    this.control.placeholder = typeof value === "string" ? value : String(value ?? "")
    this.markMeasureDirty()
  }

  set placeholderColor(value: ColorInput) {
    this.control.style.setProperty("--opentui-placeholder", colorToCss(value))
  }

  set textColor(value: ColorInput) {
    this.fg = value
    this.node.style.setProperty("--opentui-text-color", colorToCss(value))
  }

  set focusedTextColor(value: ColorInput) {
    this.node.style.setProperty("--opentui-focused-color", colorToCss(value))
  }

  set focusedBackgroundColor(value: ColorInput) {
    this.node.style.setProperty("--opentui-focused-bg", colorToCss(value))
  }

  set selectionBg(value: ColorInput) {
    this.control.style.setProperty("--opentui-selection-bg", colorToCss(value))
  }

  set selectionFg(value: ColorInput) {
    this.control.style.setProperty("--opentui-selection-fg", colorToCss(value))
  }

  set cursorColor(value: ColorInput) {
    this.cursorColorValue = value
    const color = colorToCss(value)
    if (color) this.cursor.style.setProperty("--opentui-cursor-color", color)
    if (!color) this.cursor.style.removeProperty("--opentui-cursor-color")
    this.updateCursor()
  }

  get cursorColor() {
    return this.cursorColorValue
  }

  set cursorStyle(value: unknown) {
    const options = typeof value === "object" && value ? (value as Record<string, unknown>) : undefined
    const requested = typeof value === "string" ? value : options?.style
    this.cursorStyleValue = {
      style: requested === "line" || requested === "underline" ? requested : "block",
      blinking: options?.blinking !== false,
    }
    this.cursor.dataset.style = this.cursorStyleValue.style
    this.cursor.dataset.blinking = String(this.cursorStyleValue.blinking)
    if (options && "color" in options) this.cursorColor = options.color as ColorInput
    this.updateCursor()
  }

  get cursorStyle() {
    return { ...this.cursorStyleValue }
  }

  set showCursor(value: unknown) {
    this.showCursorValue = value !== false
    this.updateCursor()
  }

  get showCursor() {
    return this.showCursorValue
  }
  set tabIndicator(_value: unknown) {}
  set tabIndicatorColor(_value: ColorInput) {}
  set scrollSpeed(_value: unknown) {}
  set scrollMargin(value: unknown) {
    this.scrollMarginValue = numeric(value)
  }
  set keyBindings(_value: unknown) {}
  set keyAliasMap(_value: unknown) {}

  set wrapMode(value: unknown) {
    this.wrapModeValue = this.inputControl ? "none" : value === "none" ? "none" : value === "char" ? "char" : "word"
    this.control.setAttribute("wrap", this.wrapModeValue === "none" ? "off" : "soft")
    ;[this.control, this.mirror, this.cursorMeasure].forEach((element) => {
      element.style.whiteSpace = this.wrapModeValue === "none" ? "pre" : "pre-wrap"
      element.style.overflowWrap = this.wrapModeValue === "none" ? "normal" : "anywhere"
      element.style.wordBreak = this.wrapModeValue === "char" ? "break-all" : "normal"
    })
    this.markMeasureDirty()
    this.updateCursor()
  }

  get wrapMode() {
    return this.wrapModeValue
  }

  set syntaxStyle(value: SyntaxStyle | null) {
    this.syntaxStyleValue = value
    this.renderMirror()
  }

  get syntaxStyle() {
    return this.syntaxStyleValue
  }

  get traits() {
    return this.traitsValue
  }

  set traits(value: EditorTraits) {
    this.traitsValue = value ?? {}
    this.emit("traits-changed", this.traitsValue)
  }

  setDisabled(value: boolean) {
    this.control.disabled = value
    this.control.setAttribute("aria-busy", String(value))
  }

  setText(value: string) {
    if (value === this.plainText) return
    this.control.value = value
    this.previousValue = value
    this.extmarks.clear()
    this.changed(false)
  }

  replaceText(value: string) {
    if (value === this.plainText) return
    this.pushUndo()
    this.control.value = value
    this.previousValue = value
    this.extmarks.clear()
    this.changed(false)
  }

  clear() {
    this.replaceText("")
  }

  insertText(value: string) {
    const selection = this.getSelection()
    const start = selection?.start ?? this.cursorOffset
    this.replaceDisplayRange(start, selection?.end ?? start, value, "end")
  }

  get cursorOffset() {
    return indexToDisplayOffset(this.plainText, this.domCursorIndex())
  }

  set cursorOffset(value: number) {
    const current = this.cursorOffset
    const maximum = displayWidth(this.plainText)
    const requested = Math.max(0, Math.min(maximum, value))
    const virtual = this.extmarks.virtualContaining(requested)
    const offset =
      virtual && requested !== virtual.start ? (requested >= current ? virtual.end : virtual.start) : requested
    const index = displayOffsetToIndex(this.plainText, offset)
    this.control.setSelectionRange(index, index)
    this.cursorChanged()
  }

  get logicalCursor() {
    const before = this.plainText.slice(0, this.domCursorIndex()).split("\n")
    return { row: before.length - 1, col: displayWidth(before.at(-1) ?? ""), offset: this.cursorOffset }
  }

  get visualCursor() {
    const width = Math.max(1, this.width)
    const logical = this.logicalCursor
    const lines = this.plainText.split("\n")
    const prior = lines
      .slice(0, logical.row)
      .reduce((count, line) => count + wrapLine(line, width, this.wrapModeValue).length, 0)
    const columnWidth = logical.col
    const absoluteRow = prior + (this.wrapModeValue === "none" ? 0 : Math.floor(columnWidth / width))
    return {
      visualRow: Math.max(0, absoluteRow - this.scrollY),
      visualCol: this.wrapModeValue === "none" ? columnWidth : columnWidth % width,
      logicalRow: logical.row,
      logicalCol: logical.col,
      offset: this.cursorOffset,
    }
  }

  get cursorCharacterOffset() {
    return this.domCursorIndex()
  }

  get scrollY() {
    return Math.max(0, Math.round(this.control.scrollTop / this.ctxValue.cellHeight))
  }

  set scrollY(value: number) {
    this.control.scrollTop = Math.max(0, value) * this.ctxValue.cellHeight
    this.mirror.scrollTop = this.control.scrollTop
    this.updateCursor()
  }

  get lineCount() {
    return this.plainText.split("\n").length
  }

  get virtualLineCount() {
    return this.virtualLines().length
  }

  gotoBufferEnd(options?: { select?: boolean }) {
    this.moveTo(displayWidth(this.plainText), options)
    return true
  }

  gotoBufferHome(options?: { select?: boolean }) {
    this.moveTo(0, options)
    return true
  }

  gotoLineStart() {
    return this.gotoLineHome()
  }

  gotoLineTextEnd() {
    return this.gotoLineEnd()
  }

  gotoLineHome(options?: { select?: boolean }) {
    this.moveTo(lineColumnToDisplayOffset(this.plainText, this.logicalCursor.row, 0), options)
    return true
  }

  gotoLineEnd(options?: { select?: boolean }) {
    const row = this.logicalCursor.row
    this.moveTo(
      lineColumnToDisplayOffset(this.plainText, row, displayWidth(this.plainText.split("\n")[row] ?? "")),
      options,
    )
    return true
  }

  gotoVisualLineHome(options?: { select?: boolean }) {
    if (this.wrapModeValue === "none") return this.gotoLineHome(options)
    this.moveTo(
      Math.max(
        lineColumnToDisplayOffset(this.plainText, this.logicalCursor.row, 0),
        this.cursorOffset - this.visualCursor.visualCol,
      ),
      options,
    )
    return true
  }

  gotoVisualLineEnd(options?: { select?: boolean }) {
    if (this.wrapModeValue === "none") return this.gotoLineEnd(options)
    const end = Math.min(
      displayWidth(this.plainText),
      this.cursorOffset + Math.max(0, this.width - this.visualCursor.visualCol),
    )
    this.moveTo(end, options)
    return true
  }

  gotoLine(line: number) {
    this.cursorOffset = lineColumnToDisplayOffset(this.plainText, line, 0)
  }

  setCursor(row: number, col: number) {
    this.cursorOffset = lineColumnToDisplayOffset(this.plainText, row, col)
  }

  getTextRange(startOffset: number, endOffset: number) {
    return this.plainText.slice(
      displayOffsetToIndex(this.plainText, startOffset),
      displayOffsetToIndex(this.plainText, endOffset),
    )
  }

  getTextRangeByCoords(startRow: number, startColumn: number, endRow: number, endColumn: number) {
    return this.getTextRange(
      lineColumnToDisplayOffset(this.plainText, startRow, startColumn),
      lineColumnToDisplayOffset(this.plainText, endRow, endColumn),
    )
  }

  deleteRange(startRow: number, startColumn: number, endRow: number, endColumn: number) {
    this.replaceDisplayRange(
      lineColumnToDisplayOffset(this.plainText, startRow, startColumn),
      lineColumnToDisplayOffset(this.plainText, endRow, endColumn),
      "",
      "end",
    )
  }

  getSelection() {
    const start = this.control.selectionStart ?? 0
    const end = this.control.selectionEnd ?? start
    return start === end
      ? null
      : { start: indexToDisplayOffset(this.plainText, start), end: indexToDisplayOffset(this.plainText, end) }
  }

  getSelectedText() {
    const selection = this.getSelection()
    return selection ? this.getTextRange(selection.start, selection.end) : ""
  }

  hasSelection() {
    return this.getSelection() !== null
  }

  setSelection(start: number, end: number) {
    this.control.setSelectionRange(
      displayOffsetToIndex(this.plainText, start),
      displayOffsetToIndex(this.plainText, end),
    )
    this.cursorChanged()
  }

  setSelectionInclusive(start: number, end: number) {
    this.setSelection(start, nextDisplayOffset(this.plainText, end))
  }

  clearSelection() {
    this.cursorOffset = this.cursorOffset
    return true
  }

  deleteSelection() {
    const selection = this.getSelection()
    if (!selection) return false
    this.replaceDisplayRange(selection.start, selection.end, "", "end")
    return true
  }

  deleteChar() {
    if (this.deleteSelection()) return true
    const offset = this.cursorOffset
    if (offset >= displayWidth(this.plainText)) return false
    const virtual = this.extmarks.virtualContaining(offset) ?? this.extmarks.virtualStartingAt(offset)
    const end = virtual?.end ?? nextDisplayOffset(this.plainText, offset)
    this.replaceDisplayRange(virtual?.start ?? offset, end, "", "end")
    return true
  }

  deleteCharBackward() {
    if (this.deleteSelection()) return true
    if (this.cursorOffset <= 0) return false
    const offset = this.cursorOffset
    const virtual =
      this.extmarks.virtualEndingAt(offset) ??
      this.extmarks.virtualContaining(previousDisplayOffset(this.plainText, offset))
    this.replaceDisplayRange(
      virtual?.start ?? previousDisplayOffset(this.plainText, offset),
      virtual?.end ?? offset,
      "",
      "end",
    )
    return true
  }

  newLine() {
    this.insertText("\n")
    return true
  }

  deleteLine() {
    const row = this.logicalCursor.row
    const lines = this.plainText.split("\n")
    const start = lineColumnToDisplayOffset(this.plainText, row, 0)
    const end =
      lineColumnToDisplayOffset(this.plainText, row, displayWidth(lines[row] ?? "")) + (row < lines.length - 1 ? 1 : 0)
    this.replaceDisplayRange(start, end, "", "start")
    return true
  }

  deleteToLineEnd() {
    const row = this.logicalCursor.row
    this.replaceDisplayRange(
      this.cursorOffset,
      lineColumnToDisplayOffset(this.plainText, row, displayWidth(this.plainText.split("\n")[row] ?? "")),
      "",
      "end",
    )
    return true
  }

  deleteToLineStart() {
    this.replaceDisplayRange(
      lineColumnToDisplayOffset(this.plainText, this.logicalCursor.row, 0),
      this.cursorOffset,
      "",
      "end",
    )
    return true
  }

  moveCursorLeft(options?: { select?: boolean }) {
    this.moveTo(previousDisplayOffset(this.plainText, this.cursorOffset), options)
    return true
  }

  moveCursorRight(options?: { select?: boolean }) {
    this.moveTo(nextDisplayOffset(this.plainText, this.cursorOffset), options)
    return true
  }

  moveCursorUp(options?: { select?: boolean }) {
    const cursor = this.logicalCursor
    if (cursor.row === 0) return false
    this.moveTo(lineColumnToDisplayOffset(this.plainText, cursor.row - 1, cursor.col), options)
    return true
  }

  moveCursorDown(options?: { select?: boolean }) {
    const cursor = this.logicalCursor
    const lines = this.plainText.split("\n")
    if (cursor.row >= lines.length - 1) return false
    this.moveTo(lineColumnToDisplayOffset(this.plainText, cursor.row + 1, cursor.col), options)
    return true
  }

  moveWordForward(options?: { select?: boolean }) {
    const index = displayOffsetToIndex(this.plainText, this.cursorOffset)
    const match = /\w+\W*|\W+/.exec(this.plainText.slice(index))
    this.moveTo(
      indexToDisplayOffset(this.plainText, Math.min(this.plainText.length, index + (match?.[0].length ?? 1))),
      options,
    )
    return true
  }

  moveWordBackward(options?: { select?: boolean }) {
    const index = displayOffsetToIndex(this.plainText, this.cursorOffset)
    const value = this.plainText.slice(0, index)
    const match = /(?:\w+|\W+)\W*$/.exec(value)
    this.moveTo(indexToDisplayOffset(this.plainText, Math.max(0, index - (match?.[0].length ?? 1))), options)
    return true
  }

  deleteWordForward() {
    this.moveWordForward({ select: true })
    return this.deleteSelection()
  }

  deleteWordBackward() {
    this.moveWordBackward({ select: true })
    return this.deleteSelection()
  }

  selectAll() {
    this.control.select()
    return true
  }

  undo() {
    const snapshot = this.undoHistory.pop()
    if (!snapshot) return false
    this.redoHistory.push(this.snapshot())
    this.restore(snapshot)
    return true
  }

  redo() {
    const snapshot = this.redoHistory.pop()
    if (!snapshot) return false
    this.undoHistory.push(this.snapshot())
    this.restore(snapshot)
    return true
  }

  handleKeyPress(event: KeyEvent) {
    if (event.name !== "return" || event.shift) return false
    event.preventDefault()
    this.submit()
    return true
  }

  handlePaste(event: PasteEvent) {
    event.preventDefault()
    this.insertText(decodePasteBytes(event.bytes))
  }

  submit() {
    this.submitHandler?.()
    this.emit(InputRenderableEvents.ENTER, this.plainText)
    return true
  }

  set onSubmit(handler: (() => void) | undefined) {
    this.submitHandler = handler
  }

  get onSubmit() {
    return this.submitHandler
  }

  set onContentChange(handler: (() => void) | undefined) {
    this.contentChangeHandler = handler
  }

  get onContentChange() {
    return this.contentChangeHandler
  }

  set onCursorChange(handler: (() => void) | undefined) {
    this.cursorChangeHandler = handler
  }

  get onCursorChange() {
    return this.cursorChangeHandler
  }

  focus() {
    super.focus()
    this.control.focus({ preventScroll: true })
    this.updateCursor()
  }

  blur() {
    super.blur()
    this.control.blur()
    this.updateCursor()
  }

  protected onResize(_width: number, _height: number) {
    this.updateCursor()
  }

  addHighlight(_line: number, _highlight: unknown) {}
  addHighlightByCharRange(_highlight: unknown) {}
  removeHighlightsByRef(_ref: number) {}
  clearLineHighlights(_line: number) {}
  clearAllHighlights() {}
  getLineHighlights(_line: number) {
    return []
  }

  private renderMirror() {
    if (!this.mirror) return
    const marks = this.extmarks
      .getAll()
      .filter((mark) => mark.styleId !== undefined)
      .toSorted((left, right) => (right.priority ?? 0) - (left.priority ?? 0))
    if (!marks.length) {
      this.mirror.textContent = this.plainText
      return
    }
    const maximum = displayWidth(this.plainText)
    const boundaries = [...new Set([0, maximum, ...marks.flatMap((mark) => [mark.start, mark.end])])]
      .filter((offset) => offset >= 0 && offset <= maximum)
      .toSorted((left, right) => left - right)
    const fragment = document.createDocumentFragment()
    for (let index = 0; index < boundaries.length - 1; index++) {
      const start = boundaries[index]!
      const end = boundaries[index + 1]!
      const text = this.getTextRange(start, end)
      if (!text) continue
      const span = document.createElement("span")
      span.textContent = text
      const mark = marks.find((value) => start >= value.start && start < value.end)
      const style = mark?.styleId === undefined ? undefined : this.syntaxStyleValue?.getStyleById(mark.styleId)
      if (style?.fg) span.style.color = colorToCss(style.fg)
      if (style?.bg) span.style.backgroundColor = colorToCss(style.bg)
      if (style?.bold) span.style.fontWeight = "700"
      if (style?.italic) span.style.fontStyle = "italic"
      if (style?.underline) span.style.textDecoration = "underline"
      if (style?.dim) span.style.opacity = "0.65"
      fragment.append(span)
    }
    this.mirror.replaceChildren(fragment)
  }

  private virtualLines() {
    return wrappedLines(this.plainText, Math.max(1, this.width), this.wrapModeValue)
  }

  private moveTo(offset: number, options?: { select?: boolean }) {
    if (options?.select) {
      const anchorIndex =
        this.control.selectionDirection === "backward"
          ? (this.control.selectionEnd ?? 0)
          : (this.control.selectionStart ?? 0)
      const anchor = indexToDisplayOffset(this.plainText, anchorIndex)
      const target = this.snapVirtualOffset(offset, offset >= this.cursorOffset)
      this.control.setSelectionRange(
        displayOffsetToIndex(this.plainText, Math.min(anchor, target)),
        displayOffsetToIndex(this.plainText, Math.max(anchor, target)),
        target < anchor ? "backward" : "forward",
      )
      this.cursorChanged()
      return
    }
    this.cursorOffset = offset
  }

  private replaceDisplayRange(start: number, end: number, value: string, selectionMode: SelectionMode = "end") {
    const maximum = displayWidth(this.plainText)
    const from = Math.max(0, Math.min(maximum, Math.min(start, end)))
    const to = Math.max(from, Math.min(maximum, Math.max(start, end)))
    if (from === to && !value) return
    this.pushUndo()
    this.control.setRangeText(
      value,
      displayOffsetToIndex(this.plainText, from),
      displayOffsetToIndex(this.plainText, to),
      selectionMode,
    )
    this.extmarks.replace(from, to - from, displayWidth(value))
    this.previousValue = this.plainText
    this.changed(true)
  }

  private snapVirtualOffset(offset: number, forward: boolean) {
    const virtual = this.extmarks.virtualContaining(offset)
    if (!virtual || offset === virtual.start) return offset
    return forward ? virtual.end : virtual.start
  }

  private domCursorIndex() {
    if (this.control.selectionDirection === "backward") return this.control.selectionStart ?? 0
    return this.control.selectionEnd ?? this.control.selectionStart ?? 0
  }

  private snapshot(): EditorSnapshot {
    return { text: this.plainText, cursor: this.cursorOffset, extmarks: this.extmarks.snapshot() }
  }

  private pushUndo(text = this.plainText, cursor = this.cursorOffset) {
    this.undoHistory.push({ text, cursor, extmarks: this.extmarks.snapshot() })
    if (this.undoHistory.length > 100) this.undoHistory.shift()
    this.redoHistory = []
  }

  private restore(snapshot: EditorSnapshot) {
    this.control.value = snapshot.text
    this.previousValue = snapshot.text
    this.extmarks.restore(snapshot.extmarks)
    const index = displayOffsetToIndex(snapshot.text, snapshot.cursor)
    this.control.setSelectionRange(index, index)
    this.changed(false)
  }

  private changed(input: boolean) {
    this.renderMirror()
    this.markMeasureDirty()
    if (input) this.emit(InputRenderableEvents.INPUT, this.plainText)
    this.emit(InputRenderableEvents.CHANGE, this.plainText)
    this.contentChangeHandler?.()
    this.cursorChanged()
  }

  private cursorChanged() {
    if ((this.control.selectionStart ?? 0) === (this.control.selectionEnd ?? 0)) {
      const offset = this.cursorOffset
      const virtual = this.extmarks.virtualContaining(offset)
      if (virtual && offset !== virtual.start) {
        const target = offset - virtual.start < virtual.end - offset ? virtual.start : virtual.end
        const index = displayOffsetToIndex(this.plainText, target)
        this.control.setSelectionRange(index, index)
      }
    }
    this.cursorChangeHandler?.()
    this.updateCursor()
  }

  private updateCursor() {
    const start = this.control.selectionStart ?? 0
    const end = this.control.selectionEnd ?? start
    const visible = this.showCursorValue && this.focused && document.activeElement === this.control && start === end
    this.cursor.hidden = !visible
    if (!visible) return

    const index = this.domCursorIndex()
    this.cursorMeasure.replaceChildren(
      document.createTextNode(this.plainText.slice(0, index)),
      this.cursorProbe,
      document.createTextNode(this.plainText.slice(index)),
    )
    this.cursorMeasure.scrollTop = this.control.scrollTop
    this.cursorMeasure.scrollLeft = this.control.scrollLeft
    const measure = this.cursorMeasure.getBoundingClientRect()
    const probe = this.cursorProbe.getBoundingClientRect()
    const column = Math.round((probe.left - measure.left) / this.ctxValue.cellWidth)
    const row = Math.round((probe.top - measure.top) / this.ctxValue.cellHeight)
    const width = this.node.clientWidth || this.width * this.ctxValue.cellWidth
    const height = this.node.clientHeight || this.height * this.ctxValue.cellHeight
    const measuredX = column * this.ctxValue.cellWidth
    const cursorWidth = this.cursorStyleValue.style === "line" ? 2 : this.ctxValue.cellWidth
    const x = measuredX + cursorWidth > width + 0.5 ? Math.max(0, width - cursorWidth) : measuredX
    const y = row * this.ctxValue.cellHeight
    if (x < 0 || y < 0 || x >= width || y + this.ctxValue.cellHeight > height + 0.5) {
      this.cursor.hidden = true
      return
    }
    this.cursor.style.left = `${x}px`
    this.cursor.style.top = `${y}px`
  }

  private markMeasureDirty() {
    try {
      this.yogaNode.markDirty()
    } catch {}
    this.requestRender()
  }
}

export function isEditBufferRenderable(value: unknown): value is TextareaRenderable {
  return value instanceof TextareaRenderable
}

export class InputRenderable extends TextareaRenderable {
  constructor(ctx: CliRenderer, options: RenderableOptions = {}) {
    super(ctx, { ...options, height: 1, minHeight: 1, maxHeight: 1, wrapMode: "none" }, "input")
  }
}

export const SelectRenderableEvents = {
  SELECTION_CHANGED: "selectionChanged",
  ITEM_SELECTED: "itemSelected",
} as const

export class SelectRenderable extends BoxRenderable {}
export const TabSelectRenderableEvents = SelectRenderableEvents
export class TabSelectRenderable extends SelectRenderable {}

export class ScrollBoxRenderable extends BoxRenderable {
  readonly content: BoxRenderable
  readonly viewport: BoxRenderable
  readonly wrapper: BoxRenderable
  readonly horizontalScrollBar: BoxRenderable
  readonly verticalScrollBar: BoxRenderable
  private scrollTopValue = 0
  private scrollLeftValue = 0
  private stickyValue = false
  private stickyStartValue: "bottom" | "top" | "left" | "right" | undefined
  private manualScroll = false
  private verticalTrack = document.createElement("div")
  private verticalThumb = document.createElement("div")
  private horizontalTrack = document.createElement("div")
  private horizontalThumb = document.createElement("div")
  private verticalScrollbarVisible = true
  private horizontalScrollbarVisible = true
  private verticalTrackColor: ColorInput
  private verticalThumbColor: ColorInput
  private horizontalTrackColor: ColorInput
  private horizontalThumbColor: ColorInput
  private viewportCullingValue = true
  private wheelX = 0
  private wheelY = 0
  private scrollAccelerationValue: ScrollAcceleration = new MacOSScrollAccel()

  constructor(ctx: CliRenderer, options: RenderableOptions = {}) {
    super(ctx, { ...options, overflow: "hidden" })
    this.node.className = "opentui-scrollbox"
    this.node.style.touchAction = "pinch-zoom"
    this.wrapper = this
    this.viewport = this
    this.content = new BoxRenderable(ctx, { id: `${this.id}-content`, width: "100%", flexShrink: 0 })
    this.content.element.dataset.opentuiScrollContent = "true"
    this.horizontalScrollBar = new BoxRenderable(ctx, { id: `${this.id}-horizontal-scrollbar`, visible: false })
    this.verticalScrollBar = new BoxRenderable(ctx, { id: `${this.id}-vertical-scrollbar`, visible: false })
    super.add(this.content)
    this.verticalTrack.className = "opentui-scrollbar-track opentui-scrollbar-vertical"
    this.verticalThumb.className = "opentui-scrollbar-thumb"
    this.horizontalTrack.className = "opentui-scrollbar-track opentui-scrollbar-horizontal"
    this.horizontalThumb.className = "opentui-scrollbar-thumb"
    this.verticalTrack.append(this.verticalThumb)
    this.horizontalTrack.append(this.horizontalThumb)
    this.node.append(this.verticalTrack, this.horizontalTrack)
    this.onLifecyclePass = () => this.reconcileScroll()
    this.stickyScroll = options.stickyScroll
    this.stickyStart = options.stickyStart
    this.scrollAcceleration = options.scrollAcceleration as ScrollAcceleration
    const viewportOptions = options.viewportOptions as RenderableOptions | undefined
    if (viewportOptions?.paddingRight !== undefined) this.paddingRight = viewportOptions.paddingRight
    this.scrollbarOptions = options.scrollbarOptions as RenderableOptions | undefined
    this.verticalScrollbarOptions = options.verticalScrollbarOptions as RenderableOptions | undefined
    this.horizontalScrollbarOptions = options.horizontalScrollbarOptions as RenderableOptions | undefined
    this.node.addEventListener(
      "wheel",
      (event) => {
        if (!(event instanceof WheelEvent)) return
        const scale =
          event.deltaMode === WheelEvent.DOM_DELTA_LINE
            ? 1
            : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
              ? this.height
              : 1 / this.ctxValue.cellHeight
        const vertical = event.shiftKey && event.deltaX === 0 ? 0 : event.deltaY * scale
        const horizontal = (event.deltaX || (event.shiftKey ? event.deltaY : 0)) * scale
        this.wheelX += horizontal
        this.wheelY += vertical
        const x = Math.trunc(this.wheelX)
        const y = Math.trunc(this.wheelY)
        this.wheelX -= x
        this.wheelY -= y
        const acceleratedY = y === 0 ? 0 : Math.sign(y) * Math.max(Math.abs(y), this.scrollAccelerationValue.tick())
        this.scrollBy({ x, y: acceleratedY })
        event.preventDefault()
      },
      { passive: false },
    )
    let touch: { x: number; y: number } | undefined
    this.node.addEventListener("touchstart", (event) => {
      if (event.touches.length !== 1) {
        touch = undefined
        return
      }
      touch = { x: event.touches[0]!.clientX, y: event.touches[0]!.clientY }
    })
    this.node.addEventListener(
      "touchmove",
      (event) => {
        if (!touch || event.touches.length !== 1) return
        const next = event.touches[0]!
        this.wheelX += (touch.x - next.clientX) / this.ctxValue.cellWidth
        this.wheelY += (touch.y - next.clientY) / this.ctxValue.cellHeight
        touch = { x: next.clientX, y: next.clientY }
        const x = Math.trunc(this.wheelX)
        const y = Math.trunc(this.wheelY)
        this.wheelX -= x
        this.wheelY -= y
        if (!x && !y) return
        this.scrollBy({ x, y })
        event.preventDefault()
      },
      { passive: false },
    )
    const endTouch = () => {
      touch = undefined
      this.wheelX = 0
      this.wheelY = 0
    }
    this.node.addEventListener("touchend", endTouch)
    this.node.addEventListener("touchcancel", endTouch)
  }

  add(value: unknown, index = this.content?.getChildrenCount() ?? 0) {
    if (!this.content) return super.add(value, index)
    const result = this.content.add(value, index)
    this.requestRender()
    return result
  }

  insertBefore(value: unknown, anchor: unknown) {
    if (!this.content) return super.insertBefore(value, anchor)
    return this.content.insertBefore(value, anchor)
  }

  remove(child: BaseRenderable) {
    if (child === this.content || !this.content) {
      super.remove(child)
      return
    }
    this.content.remove(child)
  }

  getChildren() {
    return this.content ? this.content.getChildren() : []
  }

  getChildrenCount() {
    return this.content?.getChildrenCount() ?? 0
  }

  getRenderable(id: string): BaseRenderable | undefined {
    if (id === this.id) return this
    return this.content?.getRenderable(id) ?? this.content?.findDescendantById(id)
  }

  get stickyScroll() {
    return this.stickyValue
  }

  set stickyScroll(value: unknown) {
    this.stickyValue = value === true
  }

  get stickyStart() {
    return this.stickyStartValue
  }

  set stickyStart(value: unknown) {
    this.stickyStartValue =
      value === "bottom" || value === "top" || value === "left" || value === "right" ? value : undefined
    if (this.stickyStartValue === "bottom") queueMicrotask(() => this.scrollTo(this.scrollHeight, false))
  }

  get scrollTop() {
    return this.scrollTopValue
  }

  set scrollTop(value: number) {
    this.setScrollTop(value, true)
  }

  get scrollLeft() {
    return this.scrollLeftValue
  }

  set scrollLeft(value: number) {
    const max = Math.max(0, this.scrollWidth - this.width)
    const next = Math.max(0, Math.min(max, value))
    if (next === this.scrollLeftValue) return
    this.scrollLeftValue = next
    if (this.content) this.content.translateX = -next
    this.updateScrollbars()
    this.requestRender()
  }

  get scrollHeight() {
    const children =
      this.content?.getChildren().filter((child): child is Renderable => child instanceof Renderable) ?? []
    const contentHeight = Math.max(
      this.content?.height ?? this.height,
      ...children.map((child) => child.y - (this.content?.y ?? 0) + child.height),
    )
    return Math.max(this.height, contentHeight)
  }

  get scrollWidth() {
    const children =
      this.content?.getChildren().filter((child): child is Renderable => child instanceof Renderable) ?? []
    const contentWidth = Math.max(
      this.content?.width ?? this.width,
      ...children.map((child) => child.x - (this.content?.x ?? 0) + child.width),
    )
    return Math.max(this.width, contentWidth)
  }

  scrollBy(value: number | { x: number; y: number }) {
    const y = typeof value === "number" ? value : value.y
    const x = typeof value === "number" ? 0 : value.x
    this.scrollLeft = this.scrollLeft + x
    this.setScrollTop(this.scrollTopValue + y, true)
  }

  scrollTo(value: number | { x: number; y: number }, manual = true) {
    const y = typeof value === "number" ? value : value.y
    const x = typeof value === "number" ? 0 : value.x
    this.scrollLeft = x
    this.setScrollTop(y, manual)
  }

  scrollChildIntoView(id: string) {
    const child = this.content.findDescendantById(id)
    if (!(child instanceof Renderable)) return
    if (child.y < this.y + this.scrollTopValue) this.scrollTo(child.y - this.y)
    if (child.y + child.height > this.y + this.scrollTopValue + this.height)
      this.scrollTo(child.y + child.height - this.y - this.height)
  }

  set scrollAcceleration(value: ScrollAcceleration | undefined) {
    if (value && typeof value.tick === "function") this.scrollAccelerationValue = value
  }

  get scrollAcceleration() {
    return this.scrollAccelerationValue
  }

  set viewportCulling(value: unknown) {
    this.viewportCullingValue = value !== false
    this.applyViewportCulling()
  }
  get viewportCulling() {
    return this.viewportCullingValue
  }
  set rootOptions(value: RenderableOptions | undefined) {
    if (!value) return
    Object.entries(value).forEach(([key, item]) => Reflect.set(this, key, item))
  }
  set wrapperOptions(value: RenderableOptions | undefined) {
    if (!value) return
    Object.entries(value).forEach(([key, item]) => Reflect.set(this, key, item))
  }
  set viewportOptions(value: RenderableOptions | undefined) {
    if (value?.paddingRight !== undefined) this.paddingRight = value.paddingRight
  }
  set contentOptions(value: RenderableOptions | undefined) {
    if (!value || !this.content) return
    Object.entries(value).forEach(([key, item]) => Reflect.set(this.content, key, item))
  }
  set scrollbarOptions(value: RenderableOptions | undefined) {
    this.applyScrollbarOptions("both", value)
  }
  set verticalScrollbarOptions(value: RenderableOptions | undefined) {
    this.applyScrollbarOptions("vertical", value)
  }
  set horizontalScrollbarOptions(value: RenderableOptions | undefined) {
    this.applyScrollbarOptions("horizontal", value)
  }

  private setScrollTop(value: number, manual: boolean) {
    const max = Math.max(0, this.scrollHeight - this.height)
    const next = Math.max(0, Math.min(max, value))
    const nextManual = manual && next < max
    if (next === this.scrollTopValue && nextManual === this.manualScroll) {
      this.updateScrollbars()
      return
    }
    const moved = next !== this.scrollTopValue
    this.scrollTopValue = next
    this.manualScroll = nextManual
    if (moved && this.content) this.content.translateY = -next
    this.updateScrollbars()
    if (!moved) return
    this.requestRender()
  }

  private reconcileScroll() {
    const max = Math.max(0, this.scrollHeight - this.height)
    if (this.stickyValue && (!this.manualScroll || this.scrollTopValue >= max - 1)) this.setScrollTop(max, false)
    else if (this.scrollTopValue > max) this.setScrollTop(max, this.manualScroll)
    this.scrollLeft = this.scrollLeftValue
    this.updateScrollbars()
    this.applyViewportCulling()
    this.node.dataset.scrollTop = String(this.scrollTopValue)
    this.node.dataset.scrollHeight = String(this.scrollHeight)
    this.node.dataset.scrollLeft = String(this.scrollLeftValue)
    this.node.dataset.scrollWidth = String(this.scrollWidth)
  }

  private updateScrollbars() {
    const total = this.scrollHeight
    if (!this.verticalScrollbarVisible || total <= this.height || this.height < 2) {
      this.verticalTrack.style.display = "none"
    } else {
      const thumb = Math.max(1, Math.round((this.height / total) * this.height))
      const top = Math.round((this.scrollTopValue / Math.max(1, total - this.height)) * (this.height - thumb))
      this.verticalTrack.style.display = "block"
      this.verticalTrack.style.backgroundColor = colorToCss(this.verticalTrackColor)
      this.verticalThumb.style.backgroundColor = colorToCss(this.verticalThumbColor)
      this.verticalThumb.style.height = `${thumb * this.ctxValue.cellHeight}px`
      this.verticalThumb.style.top = `${top * this.ctxValue.cellHeight}px`
    }
    const horizontalTotal = this.scrollWidth
    if (!this.horizontalScrollbarVisible || horizontalTotal <= this.width || this.width < 2) {
      this.horizontalTrack.style.display = "none"
      return
    }
    const thumb = Math.max(1, Math.round((this.width / horizontalTotal) * this.width))
    const left = Math.round((this.scrollLeftValue / Math.max(1, horizontalTotal - this.width)) * (this.width - thumb))
    this.horizontalTrack.style.display = "block"
    this.horizontalTrack.style.backgroundColor = colorToCss(this.horizontalTrackColor)
    this.horizontalThumb.style.backgroundColor = colorToCss(this.horizontalThumbColor)
    this.horizontalThumb.style.width = `${thumb * this.ctxValue.cellWidth}px`
    this.horizontalThumb.style.left = `${left * this.ctxValue.cellWidth}px`
  }

  private applyScrollbarOptions(axis: "vertical" | "horizontal" | "both", value: RenderableOptions | undefined) {
    if (!value) return
    const visible = value.visible !== false
    const track =
      value.trackOptions && typeof value.trackOptions === "object"
        ? (value.trackOptions as Record<string, unknown>)
        : {}
    if (axis === "vertical" || axis === "both") {
      this.verticalScrollbarVisible = visible
      this.verticalTrackColor = track.backgroundColor as ColorInput
      this.verticalThumbColor = track.foregroundColor as ColorInput
    }
    if (axis === "horizontal" || axis === "both") {
      this.horizontalScrollbarVisible = visible
      this.horizontalTrackColor = track.backgroundColor as ColorInput
      this.horizontalThumbColor = track.foregroundColor as ColorInput
    }
    this.updateScrollbars()
  }

  private applyViewportCulling() {
    if (!this.content) return
    for (const child of this.content.getChildren()) {
      if (!(child instanceof Renderable)) continue
      const outside = child.y + child.height < this.y || child.y > this.y + this.height
      child.element.style.contentVisibility = this.viewportCullingValue && outside ? "hidden" : "visible"
    }
  }
}

export class ASCIIFontRenderable extends TextRenderable {}

export class CodeRenderable extends TextRenderable {
  private source = ""
  private filetypeValue = "text"
  private syntaxStyleValue: SyntaxStyle | null = null
  private concealValue = true
  private drawUnstyled = true
  private streamingValue = false
  private baseScope: string | undefined
  private highlightHandler: ((...args: unknown[]) => void) | undefined
  private chunksHandler: ((...args: unknown[]) => void) | undefined

  constructor(ctx: CliRenderer, options: RenderableOptions = {}) {
    super(ctx, { ...options, content: undefined, text: undefined })
    this.node.classList.add("opentui-code")
    this.filetypeValue = typeof options.filetype === "string" ? options.filetype : "text"
    this.syntaxStyleValue = options.syntaxStyle instanceof SyntaxStyle ? options.syntaxStyle : null
    this.concealValue = options.conceal !== false
    this.drawUnstyled = options.drawUnstyledText !== false
    this.streamingValue = options.streaming === true
    this.baseScope = typeof options.baseHighlight === "string" ? options.baseHighlight : undefined
    this.highlightHandler =
      typeof options.onHighlight === "function" ? (options.onHighlight as typeof this.highlightHandler) : undefined
    this.chunksHandler =
      typeof options.onChunks === "function" ? (options.onChunks as typeof this.chunksHandler) : undefined
    this.content = options.content ?? options.text ?? ""
  }

  set content(value: unknown) {
    this.source = String(value ?? "")
    this.renderCode()
  }

  get content() {
    return this.source
  }

  set filetype(value: unknown) {
    this.filetypeValue = String(value ?? "text")
    this.node.dataset.filetype = this.filetypeValue
    this.renderCode()
  }
  get filetype() {
    return this.filetypeValue
  }
  set syntaxStyle(value: SyntaxStyle | null) {
    this.syntaxStyleValue = value
    this.renderCode()
  }
  get syntaxStyle() {
    return this.syntaxStyleValue
  }
  set treeSitterClient(_value: unknown) {}
  set conceal(value: unknown) {
    this.concealValue = value !== false
    this.renderCode()
  }
  get conceal() {
    return this.concealValue
  }
  set drawUnstyledText(value: unknown) {
    this.drawUnstyled = value !== false
    this.renderCode()
  }
  get drawUnstyledText() {
    return this.drawUnstyled
  }
  set streaming(value: unknown) {
    this.streamingValue = value === true
  }
  get streaming() {
    return this.streamingValue
  }
  set initialStyledText(value: unknown) {
    if (!this.source) this.content = value
  }
  set baseHighlight(value: unknown) {
    this.baseScope = typeof value === "string" ? value : undefined
    this.renderCode()
  }
  set onHighlight(value: unknown) {
    this.highlightHandler = typeof value === "function" ? (value as typeof this.highlightHandler) : undefined
  }
  set onChunks(value: unknown) {
    this.chunksHandler = typeof value === "function" ? (value as typeof this.chunksHandler) : undefined
  }
  get isHighlighting() {
    return false
  }
  get highlightingDone() {
    return Promise.resolve()
  }

  private renderCode() {
    if (!this.node) return
    const content =
      /^(?:md|markdown|mdx)$/.test(this.filetypeValue) && this.concealValue
        ? markdownDisplayText(this.source)
        : this.source
    const tokens = tokenizeCode(content, this.filetypeValue)
    const fragment = document.createDocumentFragment()
    for (const token of tokens) {
      const span = document.createElement("span")
      span.textContent = token.text
      applySyntaxScope(span, this.syntaxStyleValue, token.scope ?? this.baseScope)
      fragment.append(span)
    }
    this.node.replaceChildren(fragment)
    this.contentChanged()
    this.highlightHandler?.(tokens)
    this.chunksHandler?.(tokens)
  }
}

type DiffLineColor = ColorInput | { gutter?: ColorInput; content?: ColorInput }

export class DiffRenderable extends Renderable {
  private source = ""
  private model = parseDiffModel("")
  private viewValue: "unified" | "split" = "unified"
  private syncScrollValue = false
  private filetypeValue: string | undefined
  private syntaxStyleValue: SyntaxStyle | undefined
  private wrapModeValue: "word" | "char" | "none" = "none"
  private concealValue = false
  private showLineNumbersValue = true
  private foreground: ColorInput
  private selectionBackground: ColorInput
  private selectionForeground: ColorInput
  private addedBackground: ColorInput = "#1a4d1a"
  private removedBackground: ColorInput = "#4d1a1a"
  private contextBackground: ColorInput = "transparent"
  private addedContentBackground: ColorInput
  private removedContentBackground: ColorInput
  private contextContentBackground: ColorInput
  private addedSign: ColorInput = "#22c55e"
  private removedSign: ColorInput = "#ef4444"
  private addedLineBackground: ColorInput = "transparent"
  private removedLineBackground: ColorInput = "transparent"
  private lineForeground: ColorInput = "#888888"
  private lineBackground: ColorInput = "transparent"
  private lineColors = new Map<number, DiffLineColor>()
  private hunkOffsets: number[] = []
  private renderedWidth = 0
  private pendingRebuild = false

  constructor(ctx: CliRenderer, options: RenderableOptions = {}) {
    super(ctx, options)
    this.node.className = "opentui-diff"
    this.yogaNode.setMeasureFunc((width, widthMode, height, heightMode) => {
      const intrinsic = this.intrinsicWidth()
      const measuredWidth =
        widthMode === MeasureMode.Exactly
          ? width
          : widthMode === MeasureMode.AtMost
            ? Math.min(width, intrinsic)
            : intrinsic
      const measuredHeight = this.layoutHeight(Math.max(1, Math.floor(measuredWidth)))
      return {
        width: measuredWidth,
        height:
          heightMode === MeasureMode.Exactly
            ? height
            : heightMode === MeasureMode.AtMost && !insideScrollContent(this)
              ? Math.min(height, measuredHeight)
              : measuredHeight,
      }
    })
    this.source = String(options.diff ?? "")
    this.model = parseDiffModel(this.source)
    this.viewValue = options.view === "split" ? "split" : "unified"
    this.syncScrollValue = options.syncScroll === true
    this.filetypeValue = typeof options.filetype === "string" ? options.filetype : undefined
    this.syntaxStyleValue = options.syntaxStyle instanceof SyntaxStyle ? options.syntaxStyle : undefined
    this.wrapModeValue = options.wrapMode === "word" || options.wrapMode === "char" ? options.wrapMode : "none"
    this.concealValue = options.conceal === true
    this.showLineNumbersValue = options.showLineNumbers !== false
    this.foreground = options.fg as ColorInput
    this.selectionBackground = options.selectionBg as ColorInput
    this.selectionForeground = options.selectionFg as ColorInput
    this.addedBackground = (options.addedBg as ColorInput) ?? this.addedBackground
    this.removedBackground = (options.removedBg as ColorInput) ?? this.removedBackground
    this.contextBackground = (options.contextBg as ColorInput) ?? this.contextBackground
    this.addedContentBackground = options.addedContentBg as ColorInput
    this.removedContentBackground = options.removedContentBg as ColorInput
    this.contextContentBackground = options.contextContentBg as ColorInput
    this.addedSign = (options.addedSignColor as ColorInput) ?? this.addedSign
    this.removedSign = (options.removedSignColor as ColorInput) ?? this.removedSign
    this.addedLineBackground = (options.addedLineNumberBg as ColorInput) ?? this.addedLineBackground
    this.removedLineBackground = (options.removedLineNumberBg as ColorInput) ?? this.removedLineBackground
    this.lineForeground = (options.lineNumberFg as ColorInput) ?? this.lineForeground
    this.lineBackground = (options.lineNumberBg as ColorInput) ?? this.lineBackground
    this.rebuild(Math.max(1, this.width))
  }

  protected onResize(width: number, _height: number) {
    if (width === this.renderedWidth) return
    this.rebuild(width)
  }

  get diff() {
    return this.source
  }

  set diff(value: unknown) {
    const next = String(value ?? "")
    if (next === this.source) return
    this.source = next
    this.model = parseDiffModel(next)
    this.scheduleRebuild()
  }

  get view() {
    return this.viewValue
  }

  set view(value: unknown) {
    const next = value === "split" ? "split" : "unified"
    if (next === this.viewValue) return
    this.viewValue = next
    this.node.dataset.view = next
    this.scheduleRebuild()
  }

  get syncScroll() {
    return this.syncScrollValue
  }

  set syncScroll(value: unknown) {
    this.syncScrollValue = value === true
  }

  get filetype() {
    return this.filetypeValue
  }

  set filetype(value: unknown) {
    this.filetypeValue = typeof value === "string" ? value : undefined
    this.node.dataset.filetype = this.filetypeValue ?? ""
  }

  get syntaxStyle() {
    return this.syntaxStyleValue
  }

  set syntaxStyle(value: SyntaxStyle | undefined) {
    this.syntaxStyleValue = value
  }

  get wrapMode() {
    return this.wrapModeValue
  }

  set wrapMode(value: unknown) {
    const next = value === "word" || value === "char" ? value : "none"
    if (next === this.wrapModeValue) return
    this.wrapModeValue = next
    this.scheduleRebuild()
  }

  get showLineNumbers() {
    return this.showLineNumbersValue
  }

  set showLineNumbers(value: unknown) {
    const next = value !== false
    if (next === this.showLineNumbersValue) return
    this.showLineNumbersValue = next
    this.scheduleRebuild()
  }

  get conceal() {
    return this.concealValue
  }

  set conceal(value: unknown) {
    this.concealValue = value === true
  }

  get fg() {
    return this.foreground
  }

  set fg(value: ColorInput) {
    this.foreground = value
    this.scheduleRebuild()
  }

  get selectionBg() {
    return this.selectionBackground
  }

  set selectionBg(value: ColorInput) {
    this.selectionBackground = value
  }

  get selectionFg() {
    return this.selectionForeground
  }

  set selectionFg(value: ColorInput) {
    this.selectionForeground = value
  }

  get addedBg() {
    return this.addedBackground
  }
  set addedBg(value: ColorInput) {
    this.addedBackground = value
    this.scheduleRebuild()
  }
  get removedBg() {
    return this.removedBackground
  }
  set removedBg(value: ColorInput) {
    this.removedBackground = value
    this.scheduleRebuild()
  }
  get contextBg() {
    return this.contextBackground
  }
  set contextBg(value: ColorInput) {
    this.contextBackground = value
    this.scheduleRebuild()
  }
  get addedContentBg() {
    return this.addedContentBackground
  }
  set addedContentBg(value: ColorInput) {
    this.addedContentBackground = value
    this.scheduleRebuild()
  }
  get removedContentBg() {
    return this.removedContentBackground
  }
  set removedContentBg(value: ColorInput) {
    this.removedContentBackground = value
    this.scheduleRebuild()
  }
  get contextContentBg() {
    return this.contextContentBackground
  }
  set contextContentBg(value: ColorInput) {
    this.contextContentBackground = value
    this.scheduleRebuild()
  }
  get addedSignColor() {
    return this.addedSign
  }
  set addedSignColor(value: ColorInput) {
    this.addedSign = value
    this.scheduleRebuild()
  }
  get removedSignColor() {
    return this.removedSign
  }
  set removedSignColor(value: ColorInput) {
    this.removedSign = value
    this.scheduleRebuild()
  }
  get addedLineNumberBg() {
    return this.addedLineBackground
  }
  set addedLineNumberBg(value: ColorInput) {
    this.addedLineBackground = value
    this.scheduleRebuild()
  }
  get removedLineNumberBg() {
    return this.removedLineBackground
  }
  set removedLineNumberBg(value: ColorInput) {
    this.removedLineBackground = value
    this.scheduleRebuild()
  }
  get lineNumberFg() {
    return this.lineForeground
  }
  set lineNumberFg(value: ColorInput) {
    this.lineForeground = value
    this.scheduleRebuild()
  }
  get lineNumberBg() {
    return this.lineBackground
  }
  set lineNumberBg(value: ColorInput) {
    this.lineBackground = value
    this.scheduleRebuild()
  }

  setLineColor(line: number, color: DiffLineColor) {
    this.lineColors.set(line, color)
    this.scheduleRebuild()
  }

  clearLineColor(line: number) {
    this.lineColors.delete(line)
    this.scheduleRebuild()
  }

  setLineColors(colors: Map<number, DiffLineColor>) {
    this.lineColors = new Map(colors)
    this.scheduleRebuild()
  }

  clearAllLineColors() {
    this.lineColors.clear()
    this.scheduleRebuild()
  }

  highlightLines(start: number, end: number, color: DiffLineColor) {
    for (let line = start; line <= end; line++) this.lineColors.set(line, color)
    this.scheduleRebuild()
  }

  clearHighlightLines(start: number, end: number) {
    for (let line = start; line <= end; line++) this.lineColors.delete(line)
    this.scheduleRebuild()
  }

  getHunkRowOffsets() {
    if (!this.hunkOffsets.length && (this.model.unified.length || this.model.split.length))
      this.layoutHeight(Math.max(1, this.width))
    return [...this.hunkOffsets]
  }

  private scheduleRebuild() {
    try {
      this.yogaNode.markDirty()
    } catch {}
    if (this.pendingRebuild) return
    this.pendingRebuild = true
    queueMicrotask(() => {
      if (this.destroyed) return
      this.pendingRebuild = false
      this.rebuild(Math.max(1, this.width))
      this.requestRender()
    })
  }

  private intrinsicWidth() {
    const unified = Math.max(1, ...this.model.unified.map((row) => stringWidth(row.content) + this.gutterWidth()))
    if (this.viewValue === "unified") return unified
    return Math.max(
      2,
      ...this.model.split.map(
        (row) => stringWidth(row.left.content) + stringWidth(row.right.content) + this.gutterWidth() * 2,
      ),
    )
  }

  private gutterWidth() {
    if (!this.showLineNumbersValue) return 2
    const rows =
      this.viewValue === "unified" ? this.model.unified : this.model.split.flatMap((row) => [row.left, row.right])
    const digits = Math.max(1, ...rows.map((row) => String(row.lineNumber ?? "").length))
    return digits + 2
  }

  private rowHeight(content: string, width: number) {
    if (this.wrapModeValue === "none") return 1
    return Math.max(1, wrapLine(content, Math.max(1, width), this.wrapModeValue).length)
  }

  private layoutHeight(width: number) {
    const gutter = this.gutterWidth()
    let offset = 0
    this.hunkOffsets = []
    if (this.model.error) return Math.max(2, this.source.split("\n").length + 1)
    if (this.viewValue === "unified") {
      for (const row of this.model.unified) {
        if (row.hunkStart) this.hunkOffsets.push(offset)
        offset += this.rowHeight(row.content, width - gutter)
      }
      return Math.max(1, offset)
    }
    const contentWidth = Math.max(1, Math.floor(width / 2) - gutter)
    for (const row of this.model.split) {
      if (row.hunkStart) this.hunkOffsets.push(offset)
      offset += Math.max(
        this.rowHeight(row.left.content, contentWidth),
        this.rowHeight(row.right.content, contentWidth),
      )
    }
    return Math.max(1, offset)
  }

  private rebuild(width: number) {
    this.renderedWidth = width
    this.node.dataset.view = this.viewValue
    this.node.replaceChildren()
    if (this.model.error) {
      const message = document.createElement("div")
      message.className = "opentui-diff-error"
      message.textContent = `Error parsing diff: ${this.model.error.message}`
      const source = document.createElement("pre")
      source.textContent = this.source
      this.node.append(message, source)
      return
    }
    if (this.viewValue === "split") this.renderSplit(width)
    else this.renderUnified(width)
  }

  private renderUnified(width: number) {
    const gutter = this.gutterWidth()
    let logicalLine = 0
    let offset = 0
    this.hunkOffsets = []
    for (const row of this.model.unified) {
      if (row.hunkStart) this.hunkOffsets.push(offset)
      const height = this.rowHeight(row.content, width - gutter)
      const element = document.createElement("div")
      element.className = "opentui-diff-row opentui-diff-unified-row"
      element.dataset.type = row.type
      element.style.gridTemplateColumns = `${gutter * this.ctxValue.cellWidth}px minmax(0, 1fr)`
      element.style.minHeight = `${height * this.ctxValue.cellHeight}px`
      element.append(this.renderGutter(row, logicalLine), this.renderContent(row, logicalLine))
      this.node.append(element)
      logicalLine += 1
      offset += height
    }
  }

  private renderSplit(width: number) {
    const gutter = this.gutterWidth()
    const contentWidth = Math.max(1, Math.floor(width / 2) - gutter)
    let logicalLine = 0
    let offset = 0
    this.hunkOffsets = []
    for (const row of this.model.split) {
      if (row.hunkStart) this.hunkOffsets.push(offset)
      const height = Math.max(
        this.rowHeight(row.left.content, contentWidth),
        this.rowHeight(row.right.content, contentWidth),
      )
      const element = document.createElement("div")
      element.className = "opentui-diff-row opentui-diff-split-row"
      element.style.minHeight = `${height * this.ctxValue.cellHeight}px`
      element.append(this.renderSide(row.left, gutter, logicalLine), this.renderSide(row.right, gutter, logicalLine))
      this.node.append(element)
      logicalLine += 1
      offset += height
    }
  }

  private renderSide(side: DiffSide, gutter: number, line: number) {
    const element = document.createElement("div")
    element.className = "opentui-diff-side"
    element.dataset.type = side.type
    element.style.gridTemplateColumns = `${gutter * this.ctxValue.cellWidth}px minmax(0, 1fr)`
    element.append(this.renderGutter(side, line), this.renderContent(side, line))
    return element
  }

  private renderGutter(side: DiffSide, line: number) {
    const gutter = document.createElement("span")
    gutter.className = "opentui-diff-gutter"
    const sign = side.type === "add" ? "+" : side.type === "remove" ? "-" : " "
    const digits = Math.max(0, this.gutterWidth() - 2)
    const number =
      this.showLineNumbersValue && side.lineNumber !== undefined
        ? String(side.lineNumber).padStart(digits)
        : " ".repeat(digits)
    gutter.textContent = `${number} `
    const marker = document.createElement("span")
    marker.textContent = sign
    marker.style.color = colorToCss(
      side.type === "add" ? this.addedSign : side.type === "remove" ? this.removedSign : this.lineForeground,
    )
    gutter.append(marker)
    gutter.style.color = colorToCss(this.lineForeground)
    const override = this.lineColors.get(line)
    const overrideGutter =
      typeof override === "object" && override !== null && !(override instanceof RGBA) ? override.gutter : override
    gutter.style.backgroundColor = colorToCss(
      overrideGutter ??
        (side.type === "add"
          ? this.addedLineBackground
          : side.type === "remove"
            ? this.removedLineBackground
            : this.lineBackground),
    )
    return gutter
  }

  private renderContent(side: DiffSide, line: number) {
    const content = document.createElement("span")
    content.className = "opentui-diff-content"
    content.textContent = side.content || " "
    content.style.color = colorToCss(this.foreground)
    content.style.whiteSpace = this.wrapModeValue === "none" ? "pre" : "pre-wrap"
    content.style.overflowWrap = this.wrapModeValue === "none" ? "normal" : "anywhere"
    content.style.wordBreak = this.wrapModeValue === "char" ? "break-all" : "normal"
    const override = this.lineColors.get(line)
    const overrideContent =
      typeof override === "object" && override !== null && !(override instanceof RGBA) ? override.content : override
    content.style.backgroundColor = colorToCss(
      overrideContent ??
        (side.type === "add"
          ? (this.addedContentBackground ?? this.addedBackground)
          : side.type === "remove"
            ? (this.removedContentBackground ?? this.removedBackground)
            : side.type === "context"
              ? (this.contextContentBackground ?? this.contextBackground)
              : "transparent"),
    )
    return content
  }
}

export class LineNumberRenderable extends BoxRenderable {
  private target: Renderable | undefined
  private gutter = document.createElement("div")
  private minimumWidth = 3
  private gutterPadding = 1
  private numberOffset = 0
  private lineNumbersVisible = true
  private lineColors = new Map<number, unknown>()
  private lineSigns = new Map<number, unknown>()
  private hiddenLineNumbers = new Set<number>()
  private customLineNumbers = new Map<number, number>()
  private signature = ""
  private gutterWidth = 0

  constructor(ctx: CliRenderer, options: RenderableOptions = {}) {
    super(ctx, options)
    this.gutter.className = "opentui-line-numbers"
    this.node.prepend(this.gutter)
    this.minimumWidth = Math.max(0, numeric(options.minWidth, 3))
    this.gutterPadding = Math.max(0, numeric(options.paddingRight, 1))
    this.numberOffset = numeric(options.lineNumberOffset)
    this.lineNumbersVisible = options.showLineNumbers !== false
    this.fg = options.fg as ColorInput
  }

  set minWidth(value: unknown) {
    this.minimumWidth = Math.max(0, numeric(value, 3))
    this.signature = ""
    this.requestRender()
  }

  set paddingRight(value: unknown) {
    this.gutterPadding = Math.max(0, numeric(value, 1))
    this.signature = ""
    this.requestRender()
  }

  add(child: unknown) {
    if (child instanceof Renderable) this.target = child
    return super.add(child)
  }

  remove(child: BaseRenderable) {
    if (child === this.target) this.target = undefined
    super.remove(child)
  }

  set showLineNumbers(value: boolean) {
    this.lineNumbersVisible = value !== false
    this.gutter.style.display = this.lineNumbersVisible ? "block" : "none"
    this.signature = ""
    this.requestRender()
  }

  get showLineNumbers() {
    return this.lineNumbersVisible
  }

  set lineNumberOffset(value: number) {
    this.numberOffset = numeric(value)
    this.signature = ""
    this.requestRender()
  }

  get lineNumberOffset() {
    return this.numberOffset
  }

  set targetRenderable(value: Renderable | undefined) {
    this.target = value
    this.signature = ""
    this.requestRender()
  }

  setLineColor(line: number, color: unknown) {
    this.lineColors.set(line, color)
    this.signature = ""
    this.requestRender()
  }
  clearLineColor(line: number) {
    this.lineColors.delete(line)
    this.signature = ""
    this.requestRender()
  }
  clearAllLineColors() {
    this.lineColors.clear()
    this.signature = ""
    this.requestRender()
  }
  setLineColors(colors: Map<number, unknown>) {
    this.lineColors = new Map(colors)
    this.signature = ""
    this.requestRender()
  }
  getLineColors() {
    return { gutter: new Map(this.lineColors), content: new Map(this.lineColors) }
  }
  setLineSign(line: number, sign: unknown) {
    this.lineSigns.set(line, sign)
    this.signature = ""
    this.requestRender()
  }
  clearLineSign(line: number) {
    this.lineSigns.delete(line)
    this.signature = ""
    this.requestRender()
  }
  clearAllLineSigns() {
    this.lineSigns.clear()
    this.signature = ""
    this.requestRender()
  }
  setLineSigns(signs: Map<number, unknown>) {
    this.lineSigns = new Map(signs)
    this.signature = ""
    this.requestRender()
  }
  getLineSigns() {
    return new Map(this.lineSigns)
  }
  setHideLineNumbers(lines: Set<number>) {
    this.hiddenLineNumbers = new Set(lines)
    this.signature = ""
    this.requestRender()
  }
  getHideLineNumbers() {
    return new Set(this.hiddenLineNumbers)
  }
  setLineNumbers(lines: Map<number, number>) {
    this.customLineNumbers = new Map(lines)
    this.signature = ""
    this.requestRender()
  }
  getLineNumbers() {
    return new Map(this.customLineNumbers)
  }
  highlightLines(start: number, end: number, color: unknown) {
    for (let line = start; line <= end; line++) this.lineColors.set(line, color)
    this.signature = ""
    this.requestRender()
  }
  clearHighlightLines(start: number, end: number) {
    for (let line = start; line <= end; line++) this.lineColors.delete(line)
    this.signature = ""
    this.requestRender()
  }

  protected onUpdate(_deltaTime: number) {
    const text =
      this.target instanceof TextRenderable ? this.target.plainText : (this.target?.element.textContent ?? "")
    const info = this.target
      ? (Reflect.get(this.target, "lineInfo") as { lineSources?: number[] } | undefined)
      : undefined
    const sources = info?.lineSources?.length
      ? info.lineSources
      : Array.from({ length: Math.max(1, text.split("\n").length) }, (_, index) => index)
    const nextSignature = JSON.stringify({
      text,
      sources,
      visible: this.lineNumbersVisible,
      minimumWidth: this.minimumWidth,
      padding: this.gutterPadding,
      offset: this.numberOffset,
      colors: [...this.lineColors],
      signs: [...this.lineSigns],
      hidden: [...this.hiddenLineNumbers],
      numbers: [...this.customLineNumbers],
    })
    if (nextSignature === this.signature) return
    this.signature = nextSignature
    const values = sources.map((source, index) => {
      const continuation = index > 0 && sources[index - 1] === source
      const hidden = continuation || this.hiddenLineNumbers.has(source)
      const number = this.customLineNumbers.get(source) ?? source + 1 + this.numberOffset
      const sign = this.sign(this.lineSigns.get(source))
      return { source, continuation, hidden, number, ...sign }
    })
    const maxLineNumber = Math.max(sources.length + this.numberOffset, ...this.customLineNumbers.values())
    const digits = maxLineNumber > 0 ? Math.floor(Math.log10(maxLineNumber)) + 1 : 1
    const baseWidth = Math.max(this.minimumWidth, digits + this.gutterPadding + 1)
    const maxBeforeWidth = Math.max(0, ...values.map((value) => stringWidth(value.before)))
    const maxAfterWidth = Math.max(0, ...values.map((value) => stringWidth(value.after)))
    const width = Math.max(1, baseWidth + maxBeforeWidth + maxAfterWidth)
    const padding = this.lineNumbersVisible ? width : 0
    if (padding !== this.gutterWidth) {
      this.gutterWidth = padding
      this.yogaNode.setPadding(Edge.Left, padding)
      this.requestRender()
    }
    this.gutter.style.display = this.lineNumbersVisible ? "block" : "none"
    this.gutter.style.width = `${padding * this.ctxValue.cellWidth}px`
    this.gutter.replaceChildren(
      ...values.map((value) => {
        const row = document.createElement("span")
        row.className = "opentui-line-number"
        const before = document.createElement("span")
        const beforeText = value.continuation ? "" : value.before
        before.textContent = `${" ".repeat(Math.max(0, maxBeforeWidth - stringWidth(beforeText)))}${beforeText}`
        before.style.color = colorToCss(value.beforeColor)
        const number = document.createElement("span")
        const numberText = value.hidden ? "" : String(value.number)
        number.textContent = `${" ".repeat(Math.max(0, baseWidth - this.gutterPadding - numberText.length))}${numberText}`
        const after = document.createElement("span")
        const afterText = value.continuation ? "" : value.after
        after.textContent = `${afterText}${" ".repeat(
          Math.max(0, maxAfterWidth - stringWidth(afterText) + this.gutterPadding),
        )}`
        after.style.color = colorToCss(value.afterColor)
        row.append(before, number, after)
        const color = this.lineColors.get(value.source)
        const gutter =
          typeof color === "object" && color !== null && !(color instanceof RGBA)
            ? (Reflect.get(color, "gutter") as ColorInput)
            : (color as ColorInput)
        row.style.backgroundColor = colorToCss(gutter)
        return row
      }),
    )
  }

  private sign(value: unknown) {
    if (typeof value === "string") return { before: "", after: value, beforeColor: undefined, afterColor: undefined }
    if (!value || typeof value !== "object")
      return { before: "", after: "", beforeColor: undefined, afterColor: undefined }
    return {
      before: typeof Reflect.get(value, "before") === "string" ? String(Reflect.get(value, "before")) : "",
      after: typeof Reflect.get(value, "after") === "string" ? String(Reflect.get(value, "after")) : "",
      beforeColor: Reflect.get(value, "beforeColor") as ColorInput,
      afterColor: Reflect.get(value, "afterColor") as ColorInput,
    }
  }
}

export class MarkdownRenderable extends TextRenderable {
  private source = ""
  private display = ""
  private concealed = true
  private syntaxStyleValue: SyntaxStyle | null = null
  private concealCodeValue = true
  private streamingValue = false
  private tableOptionsValue: unknown
  private renderNodeValue: unknown
  private internalBlockModeValue: unknown

  constructor(ctx: CliRenderer, options: RenderableOptions = {}) {
    super(ctx, { ...options, content: undefined, text: undefined })
    this.node.classList.add("opentui-markdown")
    if (options.flexShrink === undefined) this.flexShrink = 0
    this.concealed = options.conceal !== false
    this.concealCodeValue = options.concealCode !== false
    this.syntaxStyleValue = options.syntaxStyle instanceof SyntaxStyle ? options.syntaxStyle : null
    this.streamingValue = options.streaming === true
    this.tableOptionsValue = options.tableOptions
    this.renderNodeValue = options.renderNode
    this.internalBlockModeValue = options.internalBlockMode
    this.content = options.content
  }

  get plainText() {
    return this.display
  }

  set content(value: unknown) {
    this.source = String(value ?? "")
    this.renderMarkdown()
  }

  get content() {
    return this.source
  }

  set conceal(value: unknown) {
    this.concealed = value !== false
    this.renderMarkdown()
  }
  get conceal() {
    return this.concealed
  }
  set concealCode(value: unknown) {
    this.concealCodeValue = value !== false
    this.renderMarkdown()
  }
  get concealCode() {
    return this.concealCodeValue
  }
  set syntaxStyle(value: SyntaxStyle | null) {
    this.syntaxStyleValue = value
    this.renderMarkdown()
  }
  get syntaxStyle() {
    return this.syntaxStyleValue
  }
  set treeSitterClient(_value: unknown) {}
  set streaming(value: unknown) {
    this.streamingValue = value === true
  }
  get streaming() {
    return this.streamingValue
  }
  set tableOptions(value: unknown) {
    this.tableOptionsValue = value
    this.renderMarkdown()
  }
  get tableOptions() {
    return this.tableOptionsValue
  }
  set renderNode(value: unknown) {
    this.renderNodeValue = value
  }
  get renderNode() {
    return this.renderNodeValue
  }
  set internalBlockMode(value: unknown) {
    this.internalBlockModeValue = value
  }
  get internalBlockMode() {
    return this.internalBlockModeValue
  }
  clearCache() {}
  refreshStyles() {
    this.renderMarkdown()
  }

  private renderMarkdown() {
    if (!this.node) return
    const lines = parseMarkdownLines(this.source, this.concealed)
    this.display = lines.map((line) => line.fragments.map((fragment) => fragment.text).join("")).join("\n")
    const output = document.createDocumentFragment()
    for (const line of lines) {
      const row = document.createElement("div")
      row.className = "opentui-markdown-line"
      if (line.kind) row.dataset.kind = line.kind
      for (const fragment of line.fragments) {
        const href = safeLink(fragment.href)
        const span = href ? document.createElement("a") : document.createElement("span")
        span.textContent = fragment.text
        if (href && span instanceof HTMLAnchorElement) {
          span.href = href
          span.target = "_blank"
          span.rel = "noopener noreferrer"
        }
        applySyntaxScope(span, this.syntaxStyleValue, fragment.scope, fragment)
        row.append(span)
      }
      if (!row.childNodes.length) row.append(document.createTextNode("\u00a0"))
      output.append(row)
    }
    this.node.replaceChildren(output)
    this.contentChanged()
  }
}

export class TimeToFirstDrawRenderable extends BoxRenderable {}

export class OptimizedBuffer {
  buffers: { char: Uint32Array; attributes: Uint32Array; fg: Uint16Array; bg: Uint16Array }

  constructor(
    public width = 1,
    public height = 1,
  ) {
    this.buffers = this.create(width, height)
  }

  static create(width: number, height: number) {
    return new OptimizedBuffer(width, height)
  }

  private create(width: number, height: number) {
    const size = Math.max(1, width * height)
    return {
      char: new Uint32Array(size),
      attributes: new Uint32Array(size),
      fg: new Uint16Array(size * 4),
      bg: new Uint16Array(size * 4),
    }
  }

  resize(width: number, height: number) {
    this.width = Math.max(1, width)
    this.height = Math.max(1, height)
    this.buffers = this.create(this.width, this.height)
  }

  clear() {
    Object.values(this.buffers).forEach((value) => value.fill(0))
  }
}

export class FrameBufferRenderable extends Renderable {
  frameBuffer: OptimizedBuffer
  protected respectAlpha = false
  private surface = document.createElement("div")
  private cells: HTMLSpanElement[] = []

  constructor(ctx: CliRenderer, options: RenderableOptions = {}) {
    super(ctx, options)
    this.frameBuffer = new OptimizedBuffer(
      typeof options.width === "number" ? options.width : 1,
      typeof options.height === "number" ? options.height : 1,
    )
    this.respectAlpha = options.respectAlpha === true
    this.surface.className = "opentui-framebuffer"
    this.node.append(this.surface)
    this.rebuildSurface(this.frameBuffer.width, this.frameBuffer.height)
  }

  protected onResize(width: number, height: number) {
    this.frameBuffer.resize(width, height)
    this.rebuildSurface(width, height)
  }

  protected renderSelf(_buffer: OptimizedBuffer) {
    if (this.cells.length !== this.frameBuffer.width * this.frameBuffer.height)
      this.rebuildSurface(this.frameBuffer.width, this.frameBuffer.height)
    for (let y = 0; y < this.frameBuffer.height; y++) {
      for (let x = 0; x < this.frameBuffer.width; x++) {
        const index = y * this.frameBuffer.width + x
        const cell = this.cells[index]!
        cell.textContent = String.fromCodePoint(this.frameBuffer.buffers.char[index] || 32)
        const color = index * 4
        const fg = this.frameBuffer.buffers.fg
        const bg = this.frameBuffer.buffers.bg
        const attributes = this.frameBuffer.buffers.attributes[index]!
        const inverse = Boolean(attributes & TextAttributes.INVERSE)
        const foreground = inverse ? bg : fg
        const background = inverse ? fg : bg
        const fgAlpha = this.respectAlpha ? foreground[color + 3]! / 255 : 1
        const bgAlpha = this.respectAlpha ? background[color + 3]! / 255 : 1
        cell.style.color = `rgb(${foreground[color]} ${foreground[color + 1]} ${foreground[color + 2]} / ${fgAlpha})`
        cell.style.backgroundColor = `rgb(${background[color]} ${background[color + 1]} ${background[color + 2]} / ${bgAlpha})`
        cell.style.fontWeight = attributes & TextAttributes.BOLD ? "700" : ""
        cell.style.fontStyle = attributes & TextAttributes.ITALIC ? "italic" : ""
        cell.style.textDecoration = [
          attributes & TextAttributes.UNDERLINE ? "underline" : "",
          attributes & TextAttributes.STRIKETHROUGH ? "line-through" : "",
        ]
          .filter(Boolean)
          .join(" ")
        cell.style.opacity = attributes & TextAttributes.DIM ? "0.65" : ""
        cell.style.visibility = attributes & TextAttributes.HIDDEN ? "hidden" : "visible"
        cell.style.animation = attributes & TextAttributes.BLINK ? "opentui-blink 1s steps(1) infinite" : ""
      }
    }
  }

  private rebuildSurface(width: number, height: number) {
    const rows: HTMLElement[] = []
    this.cells = []
    for (let y = 0; y < height; y++) {
      const row = document.createElement("div")
      row.className = "opentui-framebuffer-row"
      for (let x = 0; x < width; x++) {
        const cell = document.createElement("span")
        this.cells.push(cell)
        row.append(cell)
      }
      rows.push(row)
    }
    this.surface.replaceChildren(...rows)
  }
}

export class Timeline {
  private items: { target: Record<string, number>; properties: Record<string, unknown>; start: number }[] = []
  private callbacks: { callback: () => void; start: number; called: boolean }[] = []
  currentTime = 0
  isPlaying = false
  isComplete = false
  duration = 0
  loop = false
  private listeners = new Set<(timeline: Timeline) => void>()

  constructor(options: Record<string, unknown> = {}) {
    this.duration = numeric(options.duration)
    this.loop = options.loop === true
    if (options.autoplay === true) this.play()
  }

  add(target: Record<string, number>, properties: Record<string, unknown>, start = 0) {
    const duration = numeric(properties.duration)
    this.duration = Math.max(this.duration, numeric(start) + duration)
    this.items.push({ target, properties, start: numeric(start) })
    return this
  }

  once(target: Record<string, number>, properties: Record<string, unknown>) {
    return this.add(target, { ...properties, once: true })
  }

  call(callback: () => void, start = 0) {
    this.callbacks.push({ callback, start: numeric(start), called: false })
    this.duration = Math.max(this.duration, numeric(start))
    return this
  }

  sync(_timeline: Timeline, _start = 0) {
    return this
  }

  play() {
    this.isPlaying = true
    this.isComplete = false
    this.notify()
    return this
  }

  pause() {
    this.isPlaying = false
    this.notify()
    return this
  }

  restart() {
    this.currentTime = 0
    this.callbacks.forEach((item) => (item.called = false))
    return this.play()
  }

  resetItems() {
    this.restart()
  }

  update(deltaTime: number) {
    if (!this.isPlaying) return
    this.currentTime += deltaTime
    for (const item of this.items) {
      const duration = Math.max(1, numeric(item.properties.duration, 1))
      const progress = Math.max(0, Math.min(1, (this.currentTime - item.start) / duration))
      for (const [key, end] of Object.entries(item.properties)) {
        if (typeof end !== "number" || key === "duration") continue
        const initialKey = `__opentui_initial_${key}`
        const initial = Reflect.get(item.target, initialKey)
        const start = typeof initial === "number" ? initial : (item.target[key] ?? 0)
        if (initial === undefined) Reflect.set(item.target, initialKey, start)
        item.target[key] = start + (end - start) * progress
      }
      if (progress > 0 && progress < 1)
        (item.properties.onUpdate as ((value: unknown) => void) | undefined)?.({ progress })
      if (progress === 1) (item.properties.onComplete as (() => void) | undefined)?.()
    }
    this.callbacks.forEach((item) => {
      if (!item.called && this.currentTime >= item.start) {
        item.called = true
        item.callback()
      }
    })
    if (this.currentTime < this.duration) return
    if (this.loop) {
      this.restart()
      return
    }
    this.isPlaying = false
    this.isComplete = true
    this.notify()
  }

  addStateChangeListener(listener: (timeline: Timeline) => void) {
    this.listeners.add(listener)
  }

  removeStateChangeListener(listener: (timeline: Timeline) => void) {
    this.listeners.delete(listener)
  }

  private notify() {
    this.listeners.forEach((listener) => listener(this))
  }
}

const timelines = new Set<Timeline>()
let timelineRenderer: CliRenderer | undefined

export const engine = {
  defaults: { frameRate: 60 },
  attach(renderer: CliRenderer) {
    timelineRenderer = renderer
  },
  detach() {
    timelineRenderer = undefined
  },
  register(timeline: Timeline) {
    timelines.add(timeline)
    timelineRenderer?.requestLive()
  },
  unregister(timeline: Timeline) {
    timelines.delete(timeline)
    if (!timelines.size) timelineRenderer?.dropLive()
  },
  clear() {
    timelines.clear()
  },
  update(deltaTime: number) {
    timelines.forEach((timeline) => timeline.update(deltaTime))
  },
}

export function createTimeline(options: Record<string, unknown> = {}) {
  const timeline = new Timeline(options)
  engine.register(timeline)
  return timeline
}

export enum MouseButton {
  LEFT = 0,
  MIDDLE = 1,
  RIGHT = 2,
  WHEEL_UP = 4,
  WHEEL_DOWN = 5,
}

export class MouseEvent {
  readonly type: string
  readonly button: number
  readonly x: number
  readonly y: number
  readonly target: Renderable
  readonly source: Renderable
  readonly modifiers: { shift: boolean; alt: boolean; ctrl: boolean }
  readonly scroll?: { delta: number }
  private stopped = false
  private prevented = false

  constructor(
    target: Renderable,
    private event: globalThis.MouseEvent,
  ) {
    this.target = target
    this.source = target
    this.type = event.type
    this.button = event.button
    const rect = target.ctx.container.getBoundingClientRect()
    this.x = Math.floor((event.clientX - rect.left) / target.ctx.cellWidth)
    this.y = Math.floor((event.clientY - rect.top) / target.ctx.cellHeight)
    this.modifiers = { shift: event.shiftKey, alt: event.altKey, ctrl: event.ctrlKey }
    if (event instanceof WheelEvent) this.scroll = { delta: event.deltaY }
  }

  get propagationStopped() {
    return this.stopped
  }

  get defaultPrevented() {
    return this.prevented
  }

  preventDefault() {
    this.prevented = true
    this.event.preventDefault()
  }

  stopPropagation() {
    this.stopped = true
    this.event.stopPropagation()
  }
}

export class KeyEvent {
  readonly name: string
  readonly ctrl: boolean
  readonly shift: boolean
  readonly meta: boolean
  readonly super: boolean
  readonly hyper = false
  readonly option: boolean
  readonly sequence: string
  readonly raw: string
  readonly eventType: string
  readonly source: "raw" | "kitty" = "raw"
  readonly baseCode?: number
  readonly repeated: boolean
  private prevented = false
  private stopped = false

  constructor(
    value: Record<string, unknown>,
    private originalEvent?: KeyboardEvent,
  ) {
    this.name = String(value.name ?? "")
    this.ctrl = Boolean(value.ctrl)
    this.shift = Boolean(value.shift)
    this.meta = Boolean(value.meta)
    this.super = Boolean(value.super)
    this.option = Boolean(value.option)
    this.sequence = String(value.sequence ?? "")
    this.raw = String(value.raw ?? "")
    this.eventType = String(value.eventType ?? "press")
    this.baseCode = typeof value.baseCode === "number" ? value.baseCode : undefined
    this.repeated = Boolean(value.repeated)
  }

  get defaultPrevented() {
    return this.prevented
  }

  get propagationStopped() {
    return this.stopped
  }

  preventDefault() {
    this.prevented = true
    this.originalEvent?.preventDefault()
  }

  stopPropagation() {
    this.stopped = true
    this.originalEvent?.stopPropagation()
  }
}

export class PasteEvent {
  readonly type = "paste"
  private prevented = false
  private stopped = false

  constructor(
    readonly bytes: Uint8Array,
    private originalEvent?: ClipboardEvent,
  ) {}

  get defaultPrevented() {
    return this.prevented
  }

  get propagationStopped() {
    return this.stopped
  }

  preventDefault() {
    this.prevented = true
    this.originalEvent?.preventDefault()
  }

  stopPropagation() {
    this.stopped = true
    this.originalEvent?.stopPropagation()
  }
}

export function decodePasteBytes(bytes: Uint8Array) {
  return new TextDecoder().decode(bytes)
}

export const CliRenderEvents = {
  RESIZE: "resize",
  FRAME: "frame",
  FOCUS: "focus",
  BLUR: "blur",
  FOCUSED_RENDERABLE: "focused_renderable",
  FOCUSED_EDITOR: "focused_editor",
  THEME_MODE: "theme_mode",
  PALETTE: "palette",
  SELECTION: "selection",
  DESTROY: "destroy",
} as const

export const RenderableEvents = {
  FOCUSED: "focused",
  BLURRED: "blurred",
  DESTROYED: "destroyed",
} as const

function keyName(value: string) {
  const aliases: Record<string, string> = {
    ArrowUp: "up",
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right",
    Enter: "return",
    Escape: "escape",
    Backspace: "backspace",
    Delete: "delete",
    PageUp: "pageup",
    PageDown: "pagedown",
    Home: "home",
    End: "end",
    Tab: "tab",
    " ": "space",
  }
  return aliases[value] ?? value.toLowerCase()
}

class BrowserSelection {
  constructor(
    private text: string,
    readonly selectedRenderables: Renderable[] = [],
  ) {}

  getSelectedText() {
    return this.text
  }
}

class KeyInput extends EventEmitter {
  processParsedKey(value: Record<string, unknown>) {
    return this.emit("keypress", new KeyEvent(value))
  }
  processPaste(bytes: Uint8Array) {
    this.emit("paste", new PasteEvent(bytes))
  }
}

export class CliRenderer extends EventEmitter {
  readonly root: RootRenderable
  readonly keyInput = new KeyInput()
  readonly _internalKeyInput = this.keyInput
  nextRenderBuffer: OptimizedBuffer
  currentRenderBuffer: OptimizedBuffer
  readonly console = {
    onCopySelection: undefined as ((text: string) => void | Promise<void>) | undefined,
    toggle() {},
  }
  readonly capabilities = {
    kitty_keyboard: false,
    kitty_graphics: false,
    rgb: true,
    ansi256: true,
    unicode: "unicode",
  }
  readonly widthMethod = "unicode"
  readonly cellWidth: number
  readonly cellHeight: number
  width = 80
  height = 24
  frameId = 0
  isDestroyed = false
  currentFocusedRenderable: Renderable | null = null
  currentFocusedEditor: TextareaRenderable | null = null
  paletteDetectionStatus = "idle"
  targetFps = 60
  maxFps = 60
  private observer: ResizeObserver
  private rawInputHandlers: ((sequence: string) => boolean)[] = []
  private disposers: (() => void)[] = []
  private lifecyclePasses = new Set<Renderable>()
  private frame: number | undefined
  private lastFrame = performance.now()
  private liveRequests = 0
  private dirty = true
  private idleResolvers = new Set<() => void>()
  private colorScheme = matchMedia("(prefers-color-scheme: light)")

  constructor(readonly container: HTMLElement) {
    super()
    const style = getComputedStyle(container)
    this.cellWidth = measureCellWidth(
      container,
      Number.parseFloat(style.getPropertyValue("--opencode-cell-width")) || 8.4,
    )
    this.cellHeight = Number.parseFloat(style.getPropertyValue("--opencode-cell-height")) || 18
    container.style.setProperty("--opencode-cell-width", `${this.cellWidth}px`)
    this.nextRenderBuffer = new OptimizedBuffer(this.width, this.height)
    this.currentRenderBuffer = new OptimizedBuffer(this.width, this.height)
    this.root = new RootRenderable(this, container)
    this.container.tabIndex = 0
    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(container)
    engine.attach(this)

    const theme = () => {
      this.emit(CliRenderEvents.THEME_MODE, this.themeMode)
      this.emit(CliRenderEvents.PALETTE)
      this.requestRender()
    }
    this.colorScheme.addEventListener("change", theme)
    this.disposers.push(() => this.colorScheme.removeEventListener("change", theme))

    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.key === "Process") return
      const copying = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c"
      if (copying && this.currentFocusedEditor?.hasSelection()) return
      const selection = window.getSelection()
      if (
        copying &&
        selection &&
        !selection.isCollapsed &&
        selection.anchorNode &&
        this.container.contains(selection.anchorNode)
      ) {
        const text = selection.toString()
        if (!text || !navigator.clipboard?.writeText) return
        void navigator.clipboard.writeText(text).catch(() => undefined)
        return
      }
      const sequence = event.key
      if (this.rawInputHandlers.some((handler) => handler(sequence))) return
      const key = new KeyEvent(
        {
          name: keyName(event.key),
          ctrl: event.ctrlKey,
          shift: event.shiftKey,
          meta: event.altKey,
          super: event.metaKey,
          option: event.altKey,
          sequence,
          raw: sequence,
          eventType: event.repeat ? "repeat" : "press",
          repeated: event.repeat,
          baseCode: event.code.startsWith("Key") ? event.code.charCodeAt(3) : undefined,
        },
        event,
      )
      const focused = this.currentFocusedRenderable
      this.keyInput.emit("keypress", key)
      if (!key.propagationStopped) focused?.dispatchKey(key)
    }
    const keyup = (event: KeyboardEvent) => {
      this.keyInput.emit(
        "keyrelease",
        new KeyEvent({ name: keyName(event.key), eventType: "release", sequence: event.key, raw: event.key }, event),
      )
    }
    const paste = (event: ClipboardEvent) => {
      const value = event.clipboardData?.getData("text/plain")
      if (value === undefined) return
      const paste = new PasteEvent(new TextEncoder().encode(value), event)
      this.keyInput.emit("paste", paste)
      if (!paste.propagationStopped) this.currentFocusedRenderable?.dispatchPaste(paste)
    }
    const focus = () => this.emit(CliRenderEvents.FOCUS)
    const blur = () => this.emit(CliRenderEvents.BLUR)
    const restoreEditorFocus = (editor: TextareaRenderable | null) => {
      setTimeout(() => {
        if (!editor || this.currentFocusedEditor !== editor || editor.isDestroyed || !editor.focused) return
        if (
          !document.hasFocus() ||
          document.activeElement instanceof HTMLInputElement ||
          document.activeElement instanceof HTMLTextAreaElement
        )
          return
        const selection = window.getSelection()
        if (selection && !selection.isCollapsed) return
        editor.focus()
      }, 0)
    }
    const copySelection = (event: globalThis.MouseEvent) => {
      const editor = this.currentFocusedEditor
      const nativeSelection = window.getSelection()
      if (!nativeSelection || nativeSelection.isCollapsed) {
        restoreEditorFocus(editor)
        return
      }
      const text = nativeSelection.toString()
      if (!text || !this.console.onCopySelection) return
      event.stopPropagation()
      const copied = this.console.onCopySelection(text)
      void Promise.resolve(copied).finally(() => restoreEditorFocus(editor))
    }
    window.addEventListener("keydown", keydown, true)
    window.addEventListener("keyup", keyup, true)
    container.addEventListener("paste", paste, true)
    container.addEventListener("mouseup", copySelection, true)
    window.addEventListener("focus", focus)
    window.addEventListener("blur", blur)
    this.disposers.push(
      () => window.removeEventListener("keydown", keydown, true),
      () => window.removeEventListener("keyup", keyup, true),
      () => container.removeEventListener("paste", paste, true),
      () => container.removeEventListener("mouseup", copySelection, true),
      () => window.removeEventListener("focus", focus),
      () => window.removeEventListener("blur", blur),
    )
    queueMicrotask(() => {
      this.resize()
      this.requestRender()
    })
  }

  private resize() {
    const width = Math.max(1, Math.floor(this.container.clientWidth / this.cellWidth))
    const height = Math.max(1, Math.floor(this.container.clientHeight / this.cellHeight))
    if (width === this.width && height === this.height) return
    this.width = width
    this.height = height
    this.root.resize(width, height)
    this.nextRenderBuffer.resize(width, height)
    this.currentRenderBuffer.resize(width, height)
    this.emit(CliRenderEvents.RESIZE, width, height)
    this.requestRender()
  }

  private renderFrame = (now: number) => {
    this.frame = undefined
    if (this.isDestroyed) return
    const fps = Math.max(1, Math.min(this.targetFps, this.maxFps))
    if (!this.dirty && this.liveRequests > 0 && now - this.lastFrame < 1000 / fps - 2) {
      this.scheduleFrame()
      return
    }
    this.dirty = false
    const delta = Math.max(0, Math.min(250, now - this.lastFrame))
    this.lastFrame = now
    this.frameId += 1
    engine.update(delta)
    this.root.calculateLayout()
    this.root.updateLayout(delta)
    this.lifecyclePasses.forEach((renderable) => renderable.onLifecyclePass?.call(renderable))
    this.nextRenderBuffer.clear()
    this.root.renderTree(this.nextRenderBuffer, delta)
    const previous = this.currentRenderBuffer
    this.currentRenderBuffer = this.nextRenderBuffer
    this.nextRenderBuffer = previous
    this.emit(CliRenderEvents.FRAME, { frameId: this.frameId })
    this.idleResolvers.forEach((resolve) => resolve())
    this.idleResolvers.clear()
    if (this.liveRequests > 0 || this.dirty) this.scheduleFrame()
  }

  private scheduleFrame() {
    if (this.frame !== undefined || this.isDestroyed) return
    this.frame = requestAnimationFrame(this.renderFrame)
  }

  get themeMode() {
    return this.colorScheme.matches ? "light" : "dark"
  }

  async waitForThemeMode() {
    return this.themeMode
  }

  async getPalette(): Promise<TerminalColors> {
    if (this.themeMode === "light")
      return {
        palette: ["#1a1a1a", "#d1383d", "#3d9a57", "#a66b00", "#3b7dd8", "#8b5bb5", "#278a91", "#f7f7f7"],
        defaultBackground: "#f7f7f7",
        defaultForeground: "#1a1a1a",
      }
    return {
      palette: ["#0a0a0a", "#e06c75", "#7fd88f", "#fab283", "#61afef", "#c678dd", "#56b6c2", "#eeeeee"],
      defaultBackground: "#0a0a0a",
      defaultForeground: "#eeeeee",
    }
  }

  clearPaletteCache() {}
  setBackgroundColor(value: ColorInput) {
    this.container.style.backgroundColor = colorToCss(value)
  }
  setTerminalTitle(value: string) {
    document.title = value || "OpenCode Browser TUI"
  }
  toggleDebugOverlay() {
    this.container.classList.toggle("opentui-debug")
  }
  prependInputHandler(handler: (sequence: string) => boolean) {
    this.rawInputHandlers.unshift(handler)
  }
  addInputHandler(handler: (sequence: string) => boolean) {
    this.rawInputHandlers.push(handler)
  }
  removeInputHandler(handler: (sequence: string) => boolean) {
    this.rawInputHandlers = this.rawInputHandlers.filter((value) => value !== handler)
  }
  focusRenderable(renderable: Renderable) {
    const previous = this.currentFocusedRenderable
    if (previous === renderable) return
    if (previous) {
      previous._focused = false
      previous.emit(RenderableEvents.BLURRED)
    }
    this.currentFocusedRenderable = renderable
    this.currentFocusedEditor = renderable instanceof TextareaRenderable ? renderable : null
    renderable._focused = true
    if (!(renderable instanceof TextareaRenderable)) renderable.element.focus({ preventScroll: true })
    this.emit(CliRenderEvents.FOCUSED_RENDERABLE, renderable, previous)
    this.emit(CliRenderEvents.FOCUSED_EDITOR, this.currentFocusedEditor, previous)
  }
  blurRenderable(renderable: Renderable) {
    if (this.currentFocusedRenderable !== renderable) return
    this.currentFocusedRenderable = null
    this.currentFocusedEditor = null
    renderable._focused = false
    renderable.element.blur()
    this.emit(CliRenderEvents.FOCUSED_RENDERABLE, null, renderable)
    this.emit(CliRenderEvents.FOCUSED_EDITOR, null, renderable)
  }
  private renderableFromNode(node: Node) {
    let element = node instanceof Element ? node : node.parentElement
    while (element && this.container.contains(element)) {
      const id = element instanceof HTMLElement ? element.dataset.opentuiId : undefined
      let renderable: BaseRenderable | null | undefined =
        id === this.root.id ? this.root : id ? this.root.findDescendantById(id) : undefined
      while (renderable && !(renderable instanceof Renderable)) renderable = renderable.parent
      if (renderable instanceof Renderable && renderable.selectable) return renderable
      element = element.parentElement
    }
    return null
  }

  private renderablesInSelection(selection: Selection) {
    const renderables = new Set<Renderable>()
    for (let index = 0; index < selection.rangeCount; index++) {
      const range = selection.getRangeAt(index)
      const add = (node: Node) => {
        if (!range.intersectsNode(node)) return
        const renderable = this.renderableFromNode(node)
        if (renderable) renderables.add(renderable)
      }
      add(range.startContainer)
      add(range.endContainer)
      if (range.commonAncestorContainer.nodeType === Node.TEXT_NODE) {
        add(range.commonAncestorContainer)
        continue
      }
      const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) add(walker.currentNode)
    }
    return [...renderables]
  }

  getSelection() {
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed) {
      const text = selection.toString()
      if (text) return new BrowserSelection(text, this.renderablesInSelection(selection))
    }
    if (this.currentFocusedEditor?.hasSelection())
      return new BrowserSelection(this.currentFocusedEditor.getSelectedText(), [this.currentFocusedEditor])
    return null
  }
  get hasSelection() {
    return this.getSelection() !== null
  }
  clearSelection() {
    this.currentFocusedEditor?.clearSelection()
    window.getSelection()?.removeAllRanges()
  }
  triggerNotification(message: string, title = "OpenCode") {
    if (!("Notification" in window) || Notification.permission !== "granted") return false
    new Notification(title, { body: message })
    return true
  }
  requestRender() {
    this.dirty = true
    this.scheduleFrame()
  }
  requestLive() {
    this.liveRequests += 1
    this.scheduleFrame()
  }
  dropLive() {
    this.liveRequests = Math.max(0, this.liveRequests - 1)
  }
  addToHitGrid() {}
  pushHitGridScissorRect() {}
  popHitGridScissorRect() {}
  clearHitGridScissorRects() {}
  setCursorPosition() {}
  setCursorStyle() {}
  setCursorColor() {}
  setMousePointer(value: string) {
    this.container.style.cursor = value
  }
  requestSelectionUpdate() {}
  startSelection() {}
  updateSelection() {}
  registerLifecyclePass(renderable: Renderable) {
    this.lifecyclePasses.add(renderable)
  }
  unregisterLifecyclePass(renderable: Renderable) {
    this.lifecyclePasses.delete(renderable)
  }
  getLifecyclePasses() {
    return new Set(this.lifecyclePasses)
  }
  async idle() {
    if (this.frame === undefined) return
    await new Promise<void>((resolve) => this.idleResolvers.add(resolve))
  }
  flush() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame)
    this.dirty = true
    this.renderFrame(performance.now())
  }
  suspend() {}
  resume() {
    this.requestRender()
  }
  writeToScrollback() {}
  destroy() {
    if (this.isDestroyed) return
    this.isDestroyed = true
    if (this.frame !== undefined) cancelAnimationFrame(this.frame)
    this.observer.disconnect()
    this.disposers.forEach((dispose) => dispose())
    engine.detach()
    this.root.destroyRecursively()
    this.emit(CliRenderEvents.DESTROY)
    this.removeAllListeners()
  }
}

const browserRendererKey = Symbol.for("opencode.browser.renderer")

export function createBrowserRenderer(container: HTMLElement) {
  const renderer = new CliRenderer(container)
  ;(globalThis as unknown as Record<symbol, CliRenderer>)[browserRendererKey] = renderer
  return renderer
}

export async function createCliRenderer() {
  const renderer = (globalThis as unknown as Record<symbol, CliRenderer | undefined>)[browserRendererKey]
  if (renderer) return renderer
  throw new Error("The browser host requires createBrowserRenderer(container)")
}

export class MacOSScrollAccel implements ScrollAcceleration {
  private last = 0
  private velocity = 1

  tick() {
    const now = performance.now()
    this.velocity = now - this.last < 80 ? Math.min(5, this.velocity + 0.35) : 1
    this.last = now
    return this.velocity
  }
  reset() {
    this.last = 0
    this.velocity = 1
  }
}

export const defaultTextareaKeyBindings: ReadonlyArray<Record<string, unknown>> = []
export function addDefaultParsers() {}

export class Audio {
  static create() {
    return new Audio()
  }
  play() {
    return Promise.resolve()
  }
  stop() {}
  destroy() {}
}
