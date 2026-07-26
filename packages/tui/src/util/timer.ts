export function unrefTimer<T extends ReturnType<typeof setTimeout>>(timer: T) {
  if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function")
    timer.unref()
  return timer
}
