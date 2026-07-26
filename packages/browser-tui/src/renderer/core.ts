type Listener = (...args: never[]) => unknown
type ColorInput = RGBA | string | number | undefined | null
type RenderableOptions = Record<string, unknown> & { id?: string }

class EventEmitter {
  private listeners = new Map<string, Listener[]>()

  on(event: string, listener: Listener) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener])
    return this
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

export class RGBA {
  constructor(
    public r: number,
    public g: number,
    public b: number,
    public a = 1,
  ) {}

  static fromValues(r: number, g: number, b: number, a = 1) {
    return new RGBA(r, g, b, a)
  }

  static fromInts(r: number, g: number, b: number, a = 255) {
    return new RGBA(r / 255, g / 255, b / 255, a / 255)
  }

  static fromHex(value: string) {
    const hex = value.replace(/^#/, "")
    if (hex.length === 3 || hex.length === 4) {
      const parts = Array.from(hex, (part) => Number.parseInt(part + part, 16))
      return RGBA.fromInts(parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 255)
    }
    return RGBA.fromInts(
      Number.parseInt(hex.slice(0, 2), 16) || 0,
      Number.parseInt(hex.slice(2, 4), 16) || 0,
      Number.parseInt(hex.slice(4, 6), 16) || 0,
      hex.length >= 8 ? Number.parseInt(hex.slice(6, 8), 16) : 255,
    )
  }

  toInts() {
    return [this.r, this.g, this.b, this.a].map((value) => Math.round(Math.max(0, Math.min(1, value)) * 255)) as [
      number,
      number,
      number,
      number,
    ]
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

export function parseColor(input: ColorInput) {
  if (input instanceof RGBA) return input
  if (typeof input === "string") return RGBA.fromHex(input)
  return RGBA.fromInts(0, 0, 0, 0)
}

export const TextAttributes = {
  NONE: 0,
  BOLD: 1,
  DIM: 2,
  ITALIC: 4,
  UNDERLINE: 8,
  BLINK: 16,
  INVERSE: 32,
  HIDDEN: 64,
  STRIKETHROUGH: 128,
} as const

export function createTextAttributes(value: Record<string, unknown> = {}) {
  return (
    (value.bold ? TextAttributes.BOLD : 0) |
    (value.dim ? TextAttributes.DIM : 0) |
    (value.italic ? TextAttributes.ITALIC : 0) |
    (value.underline ? TextAttributes.UNDERLINE : 0) |
    (value.strikethrough ? TextAttributes.STRIKETHROUGH : 0)
  )
}

class YogaNode {
  static create() {
    return new YogaNode()
  }
  setDisplay(_value: unknown) {}
  markDirty() {}
  free() {}
}

export const Yoga = {
  default: { Node: YogaNode },
  Display: { None: 0 },
}

let renderableID = 0

export class BaseRenderable extends EventEmitter {
  id: string
  parent: BaseRenderable | null = null
  protected children: BaseRenderable[] = []
  protected node: HTMLElement
  protected destroyed = false
  protected _visible = true

  constructor(options: RenderableOptions = {}, node: HTMLElement = document.createElement("span")) {
    super()
    this.id = options.id ?? `renderable-${++renderableID}`
    this.node = node
    this.node.dataset.opentuiId = this.id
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
    const anchor = this.children[index]
    this.children.splice(Math.min(index, this.children.length), 0, value)
    this.node.insertBefore(value.element, anchor?.element ?? null)
    return this.children.length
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
  }

  getChildren() {
    return [...this.children]
  }

  getChildrenCount() {
    return this.children.length
  }

  getRenderable(id: string): BaseRenderable | undefined {
    if (this.id === id) return this
    return this.children.map((child) => child.getRenderable(id)).find(Boolean)
  }

  findDescendantById(id: string) {
    return this.children.map((child) => child.getRenderable(id)).find(Boolean)
  }

  requestRender() {}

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
  }
}

function dimension(value: unknown, axis: "x" | "y") {
  if (typeof value === "string") return value
  if (typeof value !== "number") return ""
  return `calc(${value} * var(--opencode-cell-${axis === "x" ? "width" : "height"}))`
}

function spacing(value: unknown) {
  if (typeof value !== "number") return typeof value === "string" ? value : ""
  return `calc(${value} * var(--opencode-cell-height)) calc(${value} * var(--opencode-cell-width))`
}

export class Renderable extends BaseRenderable {
  protected ctxValue: CliRenderer
  private layoutNode = new YogaNode()
  private widthValue: unknown = "auto"
  private heightValue: unknown = "auto"
  private eventHandlers = new Map<string, EventListener>()
  private selectableValue = true
  focusable = false

  constructor(ctx: CliRenderer, options: RenderableOptions = {}, node: HTMLElement = document.createElement("div")) {
    super(options, node)
    this.ctxValue = ctx
    this.node.classList.add("opentui-box")
    for (const [key, value] of Object.entries(options)) {
      if (key !== "id") Reflect.set(this, key, value)
    }
  }

  get ctx() {
    return this.ctxValue
  }

  get selectable() {
    return this.selectableValue
  }

  set selectable(value: boolean) {
    this.selectableValue = value
    this.node.style.userSelect = value === false ? "none" : "text"
  }

  getLayoutNode() {
    return this.layoutNode
  }

  get focused() {
    return this.ctxValue.currentFocusedRenderable === this
  }

  focus() {
    this.ctxValue.focusRenderable(this)
  }

  blur() {
    this.ctxValue.blurRenderable(this)
  }

  get x() {
    return Math.round(this.node.offsetLeft / this.ctxValue.cellWidth)
  }

  set x(value: number) {
    this.left = value
  }

  get y() {
    return Math.round(this.node.offsetTop / this.ctxValue.cellHeight)
  }

  set y(value: number) {
    this.top = value
  }

  get screenX() {
    return Math.round(this.node.getBoundingClientRect().left / this.ctxValue.cellWidth)
  }

  get screenY() {
    return Math.round(this.node.getBoundingClientRect().top / this.ctxValue.cellHeight)
  }

  get width() {
    return Math.max(0, Math.round(this.node.getBoundingClientRect().width / this.ctxValue.cellWidth))
  }

  set width(value: unknown) {
    this.widthValue = value
    this.node.style.width = value === "auto" ? "auto" : dimension(value, "x")
  }

  get height() {
    return Math.max(0, Math.round(this.node.getBoundingClientRect().height / this.ctxValue.cellHeight))
  }

  set height(value: unknown) {
    this.heightValue = value
    this.node.style.height = value === "auto" ? "auto" : dimension(value, "y")
  }

  get requestedWidth() {
    return this.widthValue
  }

  get requestedHeight() {
    return this.heightValue
  }

  set minWidth(value: unknown) {
    this.node.style.minWidth = dimension(value, "x")
  }
  set maxWidth(value: unknown) {
    this.node.style.maxWidth = dimension(value, "x")
  }
  set minHeight(value: unknown) {
    this.node.style.minHeight = dimension(value, "y")
  }
  set maxHeight(value: unknown) {
    this.node.style.maxHeight = dimension(value, "y")
  }
  set flexGrow(value: unknown) {
    this.node.style.flexGrow = String(value ?? 0)
  }
  set flexShrink(value: unknown) {
    this.node.style.flexShrink = String(value ?? 1)
  }
  set flexBasis(value: unknown) {
    this.node.style.flexBasis = value === "auto" ? "auto" : dimension(value, "x")
  }
  set flexDirection(value: unknown) {
    this.node.style.flexDirection = String(value).replace(
      "row-reverse",
      "row-reverse",
    ) as CSSStyleDeclaration["flexDirection"]
  }
  set flexWrap(value: unknown) {
    this.node.style.flexWrap = String(value).replace("no-wrap", "nowrap") as CSSStyleDeclaration["flexWrap"]
  }
  set alignItems(value: unknown) {
    this.node.style.alignItems = String(value).replace("flex-start", "flex-start")
  }
  set alignSelf(value: unknown) {
    this.node.style.alignSelf = String(value)
  }
  set justifyContent(value: unknown) {
    this.node.style.justifyContent = String(value).replace("space-between", "space-between")
  }
  set gap(value: unknown) {
    this.node.style.gap = spacing(value)
  }
  set rowGap(value: unknown) {
    this.node.style.rowGap = dimension(value, "y")
  }
  set columnGap(value: unknown) {
    this.node.style.columnGap = dimension(value, "x")
  }
  set padding(value: unknown) {
    this.node.style.padding = spacing(value)
  }
  set paddingX(value: unknown) {
    this.node.style.paddingLeft = this.node.style.paddingRight = dimension(value, "x")
  }
  set paddingY(value: unknown) {
    this.node.style.paddingTop = this.node.style.paddingBottom = dimension(value, "y")
  }
  set paddingTop(value: unknown) {
    this.node.style.paddingTop = dimension(value, "y")
  }
  set paddingRight(value: unknown) {
    this.node.style.paddingRight = dimension(value, "x")
  }
  set paddingBottom(value: unknown) {
    this.node.style.paddingBottom = dimension(value, "y")
  }
  set paddingLeft(value: unknown) {
    this.node.style.paddingLeft = dimension(value, "x")
  }
  set margin(value: unknown) {
    this.node.style.margin = spacing(value)
  }
  set marginX(value: unknown) {
    this.node.style.marginLeft = this.node.style.marginRight = dimension(value, "x")
  }
  set marginY(value: unknown) {
    this.node.style.marginTop = this.node.style.marginBottom = dimension(value, "y")
  }
  set marginTop(value: unknown) {
    this.node.style.marginTop = dimension(value, "y")
  }
  set marginRight(value: unknown) {
    this.node.style.marginRight = dimension(value, "x")
  }
  set marginBottom(value: unknown) {
    this.node.style.marginBottom = dimension(value, "y")
  }
  set marginLeft(value: unknown) {
    this.node.style.marginLeft = dimension(value, "x")
  }
  set position(value: unknown) {
    this.node.style.position = String(value) as CSSStyleDeclaration["position"]
  }
  set top(value: unknown) {
    this.node.style.top = dimension(value, "y")
  }
  set right(value: unknown) {
    this.node.style.right = dimension(value, "x")
  }
  set bottom(value: unknown) {
    this.node.style.bottom = dimension(value, "y")
  }
  set left(value: unknown) {
    this.node.style.left = dimension(value, "x")
  }
  set zIndex(value: unknown) {
    this.node.style.zIndex = String(value)
  }
  get zIndex() {
    return Number(this.node.style.zIndex || 0)
  }
  set overflow(value: unknown) {
    this.node.style.overflow = String(value).replace("scroll", "auto")
  }
  set opacity(value: unknown) {
    this.node.style.opacity = String(value)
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
  set border(value: unknown) {
    this.node.style.border = value ? "1px solid currentColor" : "0"
  }
  set borderColor(value: ColorInput) {
    this.node.style.borderColor = colorToCss(value)
  }
  set borderStyle(value: unknown) {
    this.node.style.borderStyle = value === "double" ? "double" : "solid"
    if (value === "rounded") this.node.style.borderRadius = "0.35rem"
  }
  set title(value: unknown) {
    this.node.dataset.title = String(value ?? "")
  }
  set attributes(value: number | undefined) {
    this.node.style.fontWeight = value && value & TextAttributes.BOLD ? "700" : ""
    this.node.style.fontStyle = value && value & TextAttributes.ITALIC ? "italic" : ""
    this.node.style.textDecoration = value && value & TextAttributes.UNDERLINE ? "underline" : ""
    this.node.style.opacity = value && value & TextAttributes.DIM ? "0.65" : this.node.style.opacity
  }

  private setDomHandler(name: string, type: string, handler: unknown) {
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

  set onMouseDown(handler: unknown) {
    this.setDomHandler("mouse-down", "mousedown", handler)
  }
  set onMouseUp(handler: unknown) {
    this.setDomHandler("mouse-up", "mouseup", handler)
  }
  set onMouseMove(handler: unknown) {
    this.setDomHandler("mouse-move", "mousemove", handler)
  }
  set onMouseOver(handler: unknown) {
    this.setDomHandler("mouse-over", "mouseenter", handler)
  }
  set onMouseOut(handler: unknown) {
    this.setDomHandler("mouse-out", "mouseleave", handler)
  }
  set onMouseScroll(handler: unknown) {
    this.setDomHandler("mouse-scroll", "wheel", handler)
  }
}

export class RootRenderable extends Renderable {
  constructor(ctx: CliRenderer, element?: HTMLElement) {
    super(ctx, { id: "root" }, element ?? document.createElement("div"))
    this.node.className = "opentui-root"
  }

  resize(_width: number, _height: number) {}
  calculateLayout() {}
}

export class BoxRenderable extends Renderable {}

export class TextNodeRenderable extends BaseRenderable {
  private value = ""
  private attributeValue = 0

  constructor(options: RenderableOptions = {}) {
    super(options, document.createElement("span"))
  }

  add(value: unknown, index?: number) {
    if (value instanceof BaseRenderable) return super.add(value, index)
    this.value += String(value ?? "")
    this.node.append(document.createTextNode(String(value ?? "")))
    return this.children.length
  }

  replace(value: unknown) {
    this.value = String(value ?? "")
    this.node.textContent = this.value
  }

  toChunks() {
    return [{ text: this.node.textContent ?? "" }]
  }

  set attributes(value: number) {
    this.attributeValue = value
    this.node.style.fontWeight = value & TextAttributes.BOLD ? "700" : ""
    this.node.style.fontStyle = value & TextAttributes.ITALIC ? "italic" : ""
    this.node.style.textDecoration = value & TextAttributes.UNDERLINE ? "underline" : ""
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
    if (value?.url) this.node.dataset.href = value.url
  }
}

export class RootTextNodeRenderable extends TextNodeRenderable {
  textParent?: TextRenderable
}

export function isTextNodeRenderable(value: unknown): value is TextNodeRenderable {
  return value instanceof TextNodeRenderable
}

export class TextRenderable extends Renderable {
  constructor(ctx: CliRenderer, options: RenderableOptions = {}) {
    super(ctx, options)
    this.node.className = "opentui-text"
  }

  getTextChildren() {
    return this.getChildren()
  }

  set content(value: unknown) {
    this.node.textContent = Array.isArray(value) ? value.join("") : String(value ?? "")
  }
  set text(value: unknown) {
    this.content = value
  }
  set wrapMode(value: unknown) {
    this.node.style.whiteSpace = value === "none" ? "pre" : "pre-wrap"
  }
}

type Extmark = { id: number; start: number; end: number; typeId?: number; [key: string]: unknown }

class Extmarks {
  private nextID = 0
  private nextType = 0
  private values: Extmark[] = []
  registerType(_name: string) {
    return ++this.nextType
  }
  create(value: { start: number; end: number; typeId?: number; [key: string]: unknown }) {
    const id = ++this.nextID
    this.values.push({ ...value, id })
    return id
  }
  clear() {
    this.values = []
  }
  getAllForTypeId(typeId: number) {
    return this.values.filter((value) => value.typeId === typeId)
  }
}

export const InputRenderableEvents = {
  CHANGE: "change",
  INPUT: "input",
  ENTER: "enter",
} as const

export class TextareaRenderable extends Renderable {
  extmarks = new Extmarks()
  traits: Record<string, unknown> = {}
  scrollY = 0
  private control: HTMLTextAreaElement | HTMLInputElement
  private submitHandler: (() => void) | undefined
  private contentChangeHandler: (() => void) | undefined
  private inputControl: boolean

  constructor(ctx: CliRenderer, options: RenderableOptions = {}, tag: "textarea" | "input" = "textarea") {
    const control = document.createElement(tag)
    super(ctx, options, control)
    this.control = control
    this.inputControl = tag === "input"
    this.node.className = "opentui-control"
    this.focusable = true
    this.control.addEventListener("input", () => {
      this.emit(InputRenderableEvents.INPUT, this.plainText)
      this.emit(InputRenderableEvents.CHANGE, this.plainText)
      this.contentChangeHandler?.()
    })
    this.control.addEventListener("keydown", (event) => {
      if (!(event instanceof KeyboardEvent)) return
      if (this.inputControl && event.key === "Enter" && !event.shiftKey) {
        event.preventDefault()
        this.submit()
      }
    })
    this.control.addEventListener("focus", () => this.ctxValue.focusRenderable(this))
    if (typeof options.initialValue === "string") this.control.value = options.initialValue
  }

  get plainText() {
    return this.control.value
  }
  set value(value: unknown) {
    this.control.value = String(value ?? "")
  }
  get value() {
    return this.control.value
  }
  set placeholder(value: unknown) {
    this.control.placeholder = String(value ?? "")
  }
  setText(value: string) {
    this.control.value = value
    this.emit(InputRenderableEvents.CHANGE, value)
    this.contentChangeHandler?.()
  }
  replaceText(value: string) {
    this.setText(value)
  }
  clear() {
    this.setText("")
  }
  insertText(value: string) {
    const start = this.cursorOffset
    this.control.setRangeText(value, start, start, "end")
    this.emit(InputRenderableEvents.INPUT, this.plainText)
    this.emit(InputRenderableEvents.CHANGE, this.plainText)
    this.contentChangeHandler?.()
  }
  get cursorOffset() {
    return this.control.selectionStart ?? 0
  }
  set cursorOffset(value: number) {
    const offset = Math.max(0, Math.min(this.plainText.length, value))
    this.control.setSelectionRange(offset, offset)
  }
  gotoBufferEnd() {
    this.cursorOffset = this.plainText.length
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
    const start = this.plainText.lastIndexOf("\n", Math.max(0, this.cursorOffset - 1)) + 1
    this.moveTo(start, options)
    return true
  }
  gotoLineEnd(options?: { select?: boolean }) {
    const end = this.plainText.indexOf("\n", this.cursorOffset)
    this.moveTo(end === -1 ? this.plainText.length : end, options)
    return true
  }
  gotoVisualLineHome(options?: { select?: boolean }) {
    return this.gotoLineHome(options)
  }
  gotoVisualLineEnd(options?: { select?: boolean }) {
    return this.gotoLineEnd(options)
  }
  gotoLine(line: number) {
    const lines = this.plainText.split("\n")
    const row = Math.max(0, Math.min(lines.length - 1, line))
    this.cursorOffset = lines.slice(0, row).reduce((total, value) => total + value.length + 1, 0)
  }
  get logicalCursor() {
    const before = this.plainText.slice(0, this.cursorOffset).split("\n")
    return { row: before.length - 1, col: before.at(-1)?.length ?? 0 }
  }
  get visualCursor() {
    const cursor = this.logicalCursor
    return { visualRow: cursor.row, visualCol: cursor.col }
  }
  deleteRange(startRow: number, startColumn: number, endRow: number, endColumn: number) {
    const lines = this.plainText.split("\n")
    const offset = (row: number, column: number) =>
      lines.slice(0, row).reduce((total, line) => total + line.length + 1, 0) + column
    this.control.setRangeText("", offset(startRow, startColumn), offset(endRow, endColumn), "end")
    this.emit(InputRenderableEvents.CHANGE, this.plainText)
    this.contentChangeHandler?.()
  }
  getTextRange(startOffset: number, endOffset: number) {
    return this.plainText.slice(startOffset, endOffset)
  }
  getTextRangeByCoords(startRow: number, startColumn: number, endRow: number, endColumn: number) {
    const lines = this.plainText.split("\n")
    const offset = (row: number, column: number) =>
      lines.slice(0, row).reduce((total, line) => total + line.length + 1, 0) + column
    return this.plainText.slice(offset(startRow, startColumn), offset(endRow, endColumn))
  }
  getSelection() {
    const start = this.control.selectionStart ?? 0
    const end = this.control.selectionEnd ?? start
    return start === end ? null : { start, end }
  }
  getSelectedText() {
    const selection = this.getSelection()
    return selection ? this.plainText.slice(selection.start, selection.end) : ""
  }
  hasSelection() {
    return this.getSelection() !== null
  }
  setSelection(start: number, end: number) {
    this.control.setSelectionRange(start, end)
  }
  setSelectionInclusive(start: number, end: number) {
    this.setSelection(start, end + 1)
  }
  clearSelection() {
    this.cursorOffset = this.cursorOffset
    return true
  }
  deleteSelection() {
    const selection = this.getSelection()
    if (!selection) return false
    this.control.setRangeText("", selection.start, selection.end, "end")
    this.changed()
    return true
  }
  deleteChar() {
    if (this.deleteSelection()) return true
    if (this.cursorOffset >= this.plainText.length) return false
    this.control.setRangeText("", this.cursorOffset, this.cursorOffset + 1, "end")
    this.changed()
    return true
  }
  deleteCharBackward() {
    if (this.deleteSelection()) return true
    if (this.cursorOffset <= 0) return false
    const offset = this.cursorOffset
    this.control.setRangeText("", offset - 1, offset, "end")
    this.changed()
    return true
  }
  newLine() {
    this.insertText("\n")
    return true
  }
  deleteLine() {
    const start = this.plainText.lastIndexOf("\n", Math.max(0, this.cursorOffset - 1)) + 1
    const next = this.plainText.indexOf("\n", this.cursorOffset)
    const end = next === -1 ? this.plainText.length : next + 1
    this.control.setRangeText("", start, end, "start")
    this.changed()
    return true
  }
  deleteToLineEnd() {
    const end = this.plainText.indexOf("\n", this.cursorOffset)
    this.control.setRangeText("", this.cursorOffset, end === -1 ? this.plainText.length : end, "end")
    this.changed()
    return true
  }
  deleteToLineStart() {
    const start = this.plainText.lastIndexOf("\n", Math.max(0, this.cursorOffset - 1)) + 1
    this.control.setRangeText("", start, this.cursorOffset, "end")
    this.changed()
    return true
  }
  moveCursorLeft(options?: { select?: boolean }) {
    this.moveTo(Math.max(0, this.cursorOffset - 1), options)
    return true
  }
  moveCursorRight(options?: { select?: boolean }) {
    this.moveTo(Math.min(this.plainText.length, this.cursorOffset + 1), options)
    return true
  }
  moveCursorUp(options?: { select?: boolean }) {
    const cursor = this.logicalCursor
    if (cursor.row === 0) return false
    const lines = this.plainText.split("\n")
    const offset = lines.slice(0, cursor.row - 1).reduce((total, line) => total + line.length + 1, 0)
    this.moveTo(offset + Math.min(cursor.col, lines[cursor.row - 1]?.length ?? 0), options)
    return true
  }
  moveCursorDown(options?: { select?: boolean }) {
    const cursor = this.logicalCursor
    const lines = this.plainText.split("\n")
    if (cursor.row >= lines.length - 1) return false
    const offset = lines.slice(0, cursor.row + 1).reduce((total, line) => total + line.length + 1, 0)
    this.moveTo(offset + Math.min(cursor.col, lines[cursor.row + 1]?.length ?? 0), options)
    return true
  }
  moveWordForward(options?: { select?: boolean }) {
    const match = /\w+\W*|\W+/.exec(this.plainText.slice(this.cursorOffset))
    this.moveTo(Math.min(this.plainText.length, this.cursorOffset + (match?.[0].length ?? 1)), options)
    return true
  }
  moveWordBackward(options?: { select?: boolean }) {
    const value = this.plainText.slice(0, this.cursorOffset)
    const match = /(?:\w+|\W+)\W*$/.exec(value)
    this.moveTo(Math.max(0, this.cursorOffset - (match?.[0].length ?? 1)), options)
    return true
  }
  deleteWordForward() {
    const start = this.cursorOffset
    this.moveWordForward({ select: true })
    const end = this.control.selectionEnd ?? start
    return this.deleteSelection() || end > start
  }
  deleteWordBackward() {
    const end = this.cursorOffset
    this.moveWordBackward({ select: true })
    const start = this.control.selectionStart ?? end
    return this.deleteSelection() || start < end
  }
  selectAll() {
    this.control.select()
    return true
  }
  undo() {
    return false
  }
  redo() {
    return false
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
  set initialValue(value: string) {
    if (!this.plainText) this.setText(value)
  }
  private moveTo(offset: number, options?: { select?: boolean }) {
    if (options?.select) {
      const anchor = this.control.selectionStart ?? this.cursorOffset
      this.control.setSelectionRange(anchor, offset)
      return
    }
    this.cursorOffset = offset
  }
  private changed() {
    this.emit(InputRenderableEvents.INPUT, this.plainText)
    this.emit(InputRenderableEvents.CHANGE, this.plainText)
    this.contentChangeHandler?.()
  }
  set cursorColor(value: ColorInput) {
    this.node.style.caretColor = colorToCss(value)
  }
}

export class InputRenderable extends TextareaRenderable {
  constructor(ctx: CliRenderer, options: RenderableOptions = {}) {
    super(ctx, options, "input")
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
  content = this
  get viewport() {
    return { x: this.x, y: this.y, width: this.width, height: this.height }
  }
  get scrollTop() {
    return this.node.scrollTop / this.ctxValue.cellHeight
  }
  set scrollTop(value: number) {
    this.node.scrollTop = value * this.ctxValue.cellHeight
  }
  get scrollHeight() {
    return this.node.scrollHeight / this.ctxValue.cellHeight
  }
  constructor(ctx: CliRenderer, options: RenderableOptions = {}) {
    super(ctx, options)
    this.node.className = "opentui-scrollbox"
  }
  scrollBy(value: number) {
    this.node.scrollBy({ top: value * this.ctxValue.cellHeight, behavior: "instant" })
  }
  scrollTo(value: number) {
    this.node.scrollTo({ top: value * this.ctxValue.cellHeight, behavior: "instant" })
  }
}

export class ASCIIFontRenderable extends TextRenderable {}
export class CodeRenderable extends TextRenderable {}
export class DiffRenderable extends TextRenderable {}
export class LineNumberRenderable extends TextRenderable {}
export class MarkdownRenderable extends TextRenderable {}
export class TimeToFirstDrawRenderable extends BoxRenderable {}

export class OptimizedBuffer {
  buffers: { char: Uint32Array; attributes: Uint32Array; fg: Uint16Array; bg: Uint16Array }
  constructor(
    public width = 1,
    public height = 1,
  ) {
    const size = width * height
    this.buffers = {
      char: new Uint32Array(size),
      attributes: new Uint32Array(size),
      fg: new Uint16Array(size),
      bg: new Uint16Array(size),
    }
  }
  clear() {
    for (const value of Object.values(this.buffers)) value.fill(0)
  }
}

export class FrameBufferRenderable extends Renderable {
  frameBuffer: OptimizedBuffer
  constructor(ctx: CliRenderer, options: RenderableOptions = {}) {
    super(ctx, options)
    this.frameBuffer = new OptimizedBuffer(
      typeof options.width === "number" ? options.width : 1,
      typeof options.height === "number" ? options.height : 1,
    )
  }
}

type StyleDefinition = {
  fg?: RGBA
  bg?: RGBA
  bold?: boolean
  italic?: boolean
  underline?: boolean
  dim?: boolean
}

type StyleDefinitionInput = Omit<StyleDefinition, "fg" | "bg"> & {
  fg?: ColorInput
  bg?: ColorInput
}

type ThemeTokenStyle = {
  scope: string[]
  style: {
    foreground?: ColorInput
    background?: ColorInput
    bold?: boolean
    italic?: boolean
    underline?: boolean
    dim?: boolean
  }
}

export class SyntaxStyle {
  private destroyed = false
  private nextID = 0
  private names = new Map<string, number>()
  private styles = new Map<string, StyleDefinition>()
  private merged = new Map<string, { fg?: RGBA; bg?: RGBA; attributes: number }>()

  static create() {
    return new SyntaxStyle()
  }

  static fromTheme(theme: ThemeTokenStyle[]) {
    return SyntaxStyle.fromStyles(
      Object.fromEntries(
        theme.flatMap((token) =>
          token.scope.map((scope) => [
            scope,
            {
              fg: token.style.foreground,
              bg: token.style.background,
              bold: token.style.bold,
              italic: token.style.italic,
              underline: token.style.underline,
              dim: token.style.dim,
            },
          ]),
        ),
      ),
    )
  }

  static fromStyles(styles: Record<string, StyleDefinitionInput>) {
    const result = SyntaxStyle.create()
    Object.entries(styles).forEach(([name, style]) => result.registerStyle(name, style))
    return result
  }

  registerStyle(name: string, style: StyleDefinitionInput) {
    this.guard()
    const id = this.nextID++
    this.names.set(name, id)
    this.styles.set(name, {
      ...style,
      fg: style.fg ? parseColor(style.fg) : undefined,
      bg: style.bg ? parseColor(style.bg) : undefined,
    })
    return id
  }

  resolveStyleId(name: string) {
    this.guard()
    return this.names.get(name) ?? null
  }

  getStyleId(name: string) {
    const id = this.resolveStyleId(name)
    if (id !== null) return id
    if (name.includes(".")) return this.resolveStyleId(name.split(".")[0]!)
    return null
  }

  get ptr() {
    this.guard()
    return 0
  }

  getStyleCount() {
    this.guard()
    return this.styles.size
  }

  clearNameCache() {}

  getStyle(name: string) {
    this.guard()
    return this.styles.get(name) ?? (name.includes(".") ? this.styles.get(name.split(".")[0]!) : undefined)
  }

  getStyleById(id: number) {
    this.guard()
    const name = [...this.names].find((entry) => entry[1] === id)?.[0]
    return name ? this.styles.get(name) : undefined
  }

  mergeStyles(...styleNames: string[]) {
    this.guard()
    const key = styleNames.join(":")
    const cached = this.merged.get(key)
    if (cached) return cached
    const style = styleNames.reduce<StyleDefinition>((result, name) => ({ ...result, ...this.getStyle(name) }), {})
    const result = {
      fg: style.fg,
      bg: style.bg,
      attributes: createTextAttributes(style),
    }
    this.merged.set(key, result)
    return result
  }

  clearCache() {
    this.guard()
    this.merged.clear()
  }

  getCacheSize() {
    this.guard()
    return this.merged.size
  }

  getAllStyles() {
    this.guard()
    return new Map(this.styles)
  }

  getRegisteredNames() {
    this.guard()
    return [...this.styles.keys()]
  }

  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.names.clear()
    this.styles.clear()
    this.merged.clear()
  }

  private guard() {
    if (this.destroyed) throw new Error("SyntaxStyle is destroyed")
  }
}

export class Timeline {
  constructor(_options: Record<string, unknown> = {}) {}
  play() {}
  pause() {}
}

export const engine = {
  attach(_renderer: CliRenderer) {},
  register(_timeline: Timeline) {},
  unregister(_timeline: Timeline) {},
}

export enum MouseButton {
  LEFT = 0,
  MIDDLE = 1,
  RIGHT = 2,
  WHEEL_UP = 4,
  WHEEL_DOWN = 5,
}

export class MouseEvent {
  readonly button: number
  readonly x: number
  readonly y: number
  readonly target: Renderable
  readonly source: Renderable
  constructor(
    target: Renderable,
    private event: globalThis.MouseEvent,
  ) {
    this.target = target
    this.source = target
    this.button = event.button
    this.x = event.clientX
    this.y = event.clientY
  }
  preventDefault() {
    this.event.preventDefault()
  }
  stopPropagation() {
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
  readonly source: string
  readonly baseCode?: number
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
    this.source = String(value.source ?? "browser")
    this.baseCode = typeof value.baseCode === "number" ? value.baseCode : undefined
  }
  preventDefault() {
    this.originalEvent?.preventDefault()
  }
  stopPropagation() {
    this.originalEvent?.stopPropagation()
  }
}

export class PasteEvent {
  constructor(readonly bytes: Uint8Array) {}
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
    " ": "space",
  }
  return aliases[value] ?? value.toLowerCase()
}

class BrowserSelection {
  getSelectedText() {
    return window.getSelection()?.toString() ?? ""
  }
}

export class CliRenderer extends EventEmitter {
  readonly root: RootRenderable
  readonly keyInput = new EventEmitter()
  readonly _internalKeyInput = this.keyInput
  readonly nextRenderBuffer = new OptimizedBuffer()
  readonly currentRenderBuffer = new OptimizedBuffer()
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
  private observer: ResizeObserver
  private rawInputHandlers: ((sequence: string) => boolean)[] = []
  private disposers: (() => void)[] = []

  constructor(readonly container: HTMLElement) {
    super()
    const style = getComputedStyle(container)
    this.cellWidth = Number.parseFloat(style.getPropertyValue("--opencode-cell-width")) || 8.4
    this.cellHeight = Number.parseFloat(style.getPropertyValue("--opencode-cell-height")) || 18
    this.root = new RootRenderable(this, container)
    this.container.tabIndex = 0
    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(container)

    const keydown = (event: KeyboardEvent) => {
      const sequence = event.key
      if (this.rawInputHandlers.some((handler) => handler(sequence))) return
      this.keyInput.emit(
        "keypress",
        new KeyEvent(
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
            source: "browser",
            baseCode: event.code.startsWith("Key") ? event.code.charCodeAt(3) : undefined,
          },
          event,
        ),
      )
    }
    const keyup = (event: KeyboardEvent) => {
      this.keyInput.emit(
        "keyrelease",
        new KeyEvent({ name: keyName(event.key), eventType: "release", source: "browser" }, event),
      )
    }
    const paste = (event: ClipboardEvent) => {
      const value = event.clipboardData?.getData("text/plain")
      if (value === undefined) return
      this.keyInput.emit("paste", new PasteEvent(new TextEncoder().encode(value)))
    }
    const focus = () => this.emit(CliRenderEvents.FOCUS)
    const blur = () => this.emit(CliRenderEvents.BLUR)
    container.addEventListener("keydown", keydown)
    container.addEventListener("keyup", keyup)
    container.addEventListener("paste", paste)
    window.addEventListener("focus", focus)
    window.addEventListener("blur", blur)
    this.disposers.push(
      () => container.removeEventListener("keydown", keydown),
      () => container.removeEventListener("keyup", keyup),
      () => container.removeEventListener("paste", paste),
      () => window.removeEventListener("focus", focus),
      () => window.removeEventListener("blur", blur),
    )
    queueMicrotask(() => this.resize())
  }

  private resize() {
    const width = Math.max(1, Math.floor(this.container.clientWidth / this.cellWidth))
    const height = Math.max(1, Math.floor(this.container.clientHeight / this.cellHeight))
    if (width === this.width && height === this.height) return
    this.width = width
    this.height = height
    this.emit(CliRenderEvents.RESIZE, width, height)
  }

  get themeMode() {
    return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"
  }

  async waitForThemeMode() {
    return this.themeMode
  }

  async getPalette() {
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
  removeInputHandler(handler: (sequence: string) => boolean) {
    this.rawInputHandlers = this.rawInputHandlers.filter((value) => value !== handler)
  }
  focusRenderable(renderable: Renderable) {
    const previous = this.currentFocusedRenderable
    if (previous === renderable) return
    this.currentFocusedRenderable = renderable
    this.currentFocusedEditor = renderable instanceof TextareaRenderable ? renderable : null
    renderable.element.focus({ preventScroll: true })
    previous?.emit(RenderableEvents.BLURRED)
    renderable.emit(RenderableEvents.FOCUSED)
    this.emit(CliRenderEvents.FOCUSED_RENDERABLE, renderable, previous)
    this.emit(CliRenderEvents.FOCUSED_EDITOR, this.currentFocusedEditor, previous)
  }
  blurRenderable(renderable: Renderable) {
    if (this.currentFocusedRenderable !== renderable) return
    this.currentFocusedRenderable = null
    this.currentFocusedEditor = null
    renderable.element.blur()
    renderable.emit(RenderableEvents.BLURRED)
    this.emit(CliRenderEvents.FOCUSED_RENDERABLE, null, renderable)
  }
  getSelection() {
    return window.getSelection()?.toString() ? new BrowserSelection() : null
  }
  get hasSelection() {
    return this.getSelection() !== null
  }
  clearSelection() {
    window.getSelection()?.removeAllRanges()
  }
  triggerNotification(message: string, title = "OpenCode") {
    if (!("Notification" in window) || Notification.permission !== "granted") return false
    new Notification(title, { body: message })
    return true
  }
  requestRender() {}
  requestLive() {}
  dropLive() {}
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
  registerLifecyclePass() {}
  unregisterLifecyclePass() {}
  getLifecyclePasses() {
    return new Set<Renderable>()
  }
  async idle() {}
  suspend() {}
  resume() {}
  writeToScrollback() {}
  destroy() {
    if (this.isDestroyed) return
    this.isDestroyed = true
    this.observer.disconnect()
    for (const dispose of this.disposers) dispose()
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

export class MacOSScrollAccel {
  tick() {
    return 3
  }
  reset() {}
}

export const defaultTextareaKeyBindings: ReadonlyArray<Record<string, unknown>> = []
export function addDefaultParsers() {}

type SlotPlugin = {
  id: string
  order?: number
  slots: Record<string, (context: unknown, props: unknown) => unknown>
}

export function createSlotRegistry(
  _renderer: CliRenderer,
  _name: string,
  context: unknown,
  options: { onPluginError?: (event: Record<string, unknown>) => void } = {},
) {
  const plugins = new Map<string, SlotPlugin>()
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach((listener) => listener())
  return {
    context,
    register(plugin: SlotPlugin) {
      plugins.set(plugin.id, plugin)
      notify()
      return () => {
        plugins.delete(plugin.id)
        notify()
      }
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    resolveEntries(name: string) {
      return [...plugins.values()]
        .filter((plugin) => typeof plugin.slots[name] === "function")
        .sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
        .map((plugin) => ({ id: plugin.id, renderer: plugin.slots[name] }))
    },
    reportPluginError(event: Record<string, unknown>) {
      const failure = { ...event, error: event.error instanceof Error ? event.error : new Error(String(event.error)) }
      options.onPluginError?.(failure)
      return failure
    },
  }
}
