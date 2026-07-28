export class RuntimeRunBusyError extends Error {
  readonly name = "RuntimeRunBusyError"

  constructor(readonly sessionID: string) {
    super(`A provider turn is already running for session ${sessionID}`)
  }
}

type ActiveRun = {
  sessionID: string
  controller: AbortController
  completed: Promise<void>
  complete(): void
}

export class RuntimeRunCoordinator {
  private active: ActiveRun | undefined
  private mutations = Promise.resolve()
  private pendingMutations = 0

  activeSessionID() {
    return this.active?.sessionID
  }

  async run<T>(
    sessionID: string,
    signal: AbortSignal,
    operation: (controller: AbortController) => Promise<T>,
  ): Promise<T> {
    if (this.active || this.pendingMutations)
      throw new RuntimeRunBusyError(this.active?.sessionID ?? "runtime-state-mutation")
    if (signal.aborted) throw new DOMException("The operation was aborted", "AbortError")
    const controller = new AbortController()
    let complete = () => {}
    const completed = new Promise<void>((resolve) => {
      complete = resolve
    })
    const active = { sessionID, controller, completed, complete }
    const abort = () => controller.abort()
    this.active = active
    signal.addEventListener("abort", abort, { once: true })
    try {
      return await operation(controller)
    } finally {
      signal.removeEventListener("abort", abort)
      if (this.active === active) this.active = undefined
      active.complete()
    }
  }

  abort(sessionID: string) {
    if (this.active?.sessionID !== sessionID) return false
    this.active.controller.abort()
    return true
  }

  async abortAndWait(sessionID: string) {
    const active = this.active
    if (active?.sessionID !== sessionID) return false
    active.controller.abort()
    await active.completed
    return true
  }

  abortActive() {
    this.active?.controller.abort()
  }

  mutate<T>(operation: () => Promise<T>) {
    return this.enqueueMutation(operation)
  }

  mutateAfterAbort<T>(sessionID: string, operation: () => Promise<T>) {
    return this.enqueueMutation(operation, sessionID)
  }

  private enqueueMutation<T>(operation: () => Promise<T>, abortSessionID?: string) {
    this.pendingMutations += 1
    const active = this.active
    if (active && active.sessionID === abortSessionID) active.controller.abort()
    const waiting = active?.completed ?? Promise.resolve()
    const queued = this.mutations.then(() => waiting).then(operation)
    const settled = queued.then(
      (value) => {
        this.pendingMutations -= 1
        return value
      },
      (error: unknown) => {
        this.pendingMutations -= 1
        throw error
      },
    )
    this.mutations = settled.then(
      () => {},
      () => {},
    )
    return settled
  }
}
