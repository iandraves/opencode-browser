export type BrowserExtmark = {
  id: number
  start: number
  end: number
  typeId?: number
  virtual?: boolean
  styleId?: number
  priority?: number
  metadata?: unknown
  [key: string]: unknown
}

export type BrowserExtmarkInput = {
  start: number
  end: number
  typeId?: number
  virtual?: boolean
  styleId?: number
  priority?: number
  metadata?: unknown
  [key: string]: unknown
}

export type ExtmarkSnapshot = {
  values: BrowserExtmark[]
  nextID: number
  nextType: number
  types: [string, number][]
}

export class BrowserExtmarks {
  private nextID = 0
  private nextType = 0
  private values: BrowserExtmark[] = []
  private types = new Map<string, number>()

  constructor(private onChange: () => void = () => {}) {}

  registerType(name: string) {
    const existing = this.types.get(name)
    if (existing !== undefined) return existing
    const id = ++this.nextType
    this.types.set(name, id)
    return id
  }

  create(value: BrowserExtmarkInput) {
    const id = ++this.nextID
    this.values.push({ ...value, id })
    this.onChange()
    return id
  }

  delete(id: number) {
    const next = this.values.filter((value) => value.id !== id)
    if (next.length === this.values.length) return false
    this.values = next
    this.onChange()
    return true
  }

  get(id: number) {
    return this.values.find((value) => value.id === id) ?? null
  }

  getAll() {
    return this.values.map((value) => ({ ...value }))
  }

  getVirtual() {
    return this.getAll().filter((value) => value.virtual)
  }

  getAtOffset(offset: number) {
    return this.getAll().filter((value) => offset >= value.start && offset < value.end)
  }

  getAllForTypeId(typeId: number) {
    return this.getAll().filter((value) => value.typeId === typeId)
  }

  getMetadataFor(id: number) {
    return this.get(id)?.metadata
  }

  clear() {
    if (!this.values.length) return
    this.values = []
    this.onChange()
  }

  replace(start: number, removed: number, inserted: number) {
    if (removed > 0) this.deleteRange(start, removed)
    if (inserted > 0) this.insertRange(start, inserted)
    this.onChange()
  }

  virtualContaining(offset: number) {
    return this.values.find((value) => value.virtual && offset >= value.start && offset < value.end)
  }

  virtualStartingAt(offset: number) {
    return this.values.find((value) => value.virtual && value.start === offset)
  }

  virtualEndingAt(offset: number) {
    return this.values.find((value) => value.virtual && value.end === offset)
  }

  snapshot(): ExtmarkSnapshot {
    return {
      values: this.getAll(),
      nextID: this.nextID,
      nextType: this.nextType,
      types: [...this.types],
    }
  }

  restore(snapshot: ExtmarkSnapshot) {
    this.values = snapshot.values.map((value) => ({ ...value }))
    this.nextID = snapshot.nextID
    this.nextType = snapshot.nextType
    this.types = new Map(snapshot.types)
    this.onChange()
  }

  private insertRange(offset: number, length: number) {
    this.values = this.values.map((value) => {
      if (value.start >= offset) return { ...value, start: value.start + length, end: value.end + length }
      if (value.end > offset) return { ...value, end: value.end + length }
      return value
    })
  }

  private deleteRange(offset: number, length: number) {
    const end = offset + length
    this.values = this.values.flatMap((value) => {
      if (value.end <= offset) return [value]
      if (value.start >= end) return [{ ...value, start: value.start - length, end: value.end - length }]
      if (value.start >= offset && value.end <= end) return []
      if (value.start < offset && value.end > end) return [{ ...value, end: value.end - length }]
      if (value.start < offset && value.end > offset)
        return [{ ...value, end: value.end - (Math.min(value.end, end) - offset) }]
      if (value.start < end && value.end > end) return [{ ...value, start: offset, end: value.end - length }]
      return [value]
    })
  }
}
