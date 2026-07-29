export function limitMessageHistory<T>(messages: readonly T[], full: boolean, limit = 100) {
  if (full || messages.length <= limit) return { removed: [] as T[], visible: [...messages] }
  const start = messages.length - limit
  return { removed: messages.slice(0, start), visible: messages.slice(start) }
}
