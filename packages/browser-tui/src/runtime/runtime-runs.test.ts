import { describe, expect, test } from "bun:test"
import { RuntimeRunBusyError, RuntimeRunCoordinator } from "./runtime-runs"

describe("RuntimeRunCoordinator", () => {
  test("rejects a provider turn for another session while one is active", async () => {
    const runs = new RuntimeRunCoordinator()
    const first = deferred<void>()
    const running = runs.run("session-a", new AbortController().signal, async () => {
      await first.promise
      return "complete"
    })

    await expect(runs.run("session-b", new AbortController().signal, async () => "unexpected")).rejects.toBeInstanceOf(
      RuntimeRunBusyError,
    )
    expect(runs.activeSessionID()).toBe("session-a")

    first.resolve(undefined)
    await expect(running).resolves.toBe("complete")
    expect(runs.activeSessionID()).toBeUndefined()
  })

  test("delete mutation does not run until the aborted active turn fully drains", async () => {
    const runs = new RuntimeRunCoordinator()
    const drained = deferred<void>()
    const events: string[] = []
    const running = runs.run("session", new AbortController().signal, async (controller) => {
      await new Promise<void>((resolve) => controller.signal.addEventListener("abort", () => resolve(), { once: true }))
      events.push("aborted")
      await drained.promise
      events.push("drained")
    })

    const deleting = runs.mutateAfterAbort("session", async () => events.push("delete"))
    await waitFor(() => events.includes("aborted"))
    expect(events).toEqual(["aborted"])

    drained.resolve(undefined)
    await Promise.all([running, deleting])
    expect(events).toEqual(["aborted", "drained", "delete"])
  })

  test("endpoint mutations wait for the active turn and block new turns", async () => {
    const runs = new RuntimeRunCoordinator()
    const turn = deferred<void>()
    const events: string[] = []
    const running = runs.run("session-a", new AbortController().signal, async () => {
      events.push("run")
      await turn.promise
      events.push("run-complete")
    })
    const endpoint = runs.mutate(async () => events.push("endpoint"))

    await expect(runs.run("session-b", new AbortController().signal, async () => "unexpected")).rejects.toBeInstanceOf(
      RuntimeRunBusyError,
    )
    expect(events).toEqual(["run"])

    turn.resolve(undefined)
    await Promise.all([running, endpoint])
    expect(events).toEqual(["run", "run-complete", "endpoint"])
  })

  test("state reads wait until a mutation is fully committed", async () => {
    const runs = new RuntimeRunCoordinator()
    const committed = deferred<void>()
    const events: string[] = []
    const mutation = runs.mutate(async () => {
      events.push("mutation")
      await committed.promise
      events.push("committed")
    })
    await waitFor(() => events.includes("mutation"))

    const read = runs.read(async () => events.push("read"))
    expect(events).toEqual(["mutation"])
    committed.resolve(undefined)
    await Promise.all([mutation, read])
    expect(events).toEqual(["mutation", "committed", "read"])
  })

  test("state reads do not reject an otherwise idle provider turn", async () => {
    const runs = new RuntimeRunCoordinator()
    const finished = deferred<void>()
    const reading = runs.read(async () => finished.promise)

    await expect(runs.run("session", new AbortController().signal, async () => "complete")).resolves.toBe("complete")
    finished.resolve(undefined)
    await reading
  })

  test("removes a cancelled endpoint mutation while an active turn drains", async () => {
    const runs = new RuntimeRunCoordinator()
    const turn = deferred<void>()
    let mutated = false
    const running = runs.run("session", new AbortController().signal, async () => turn.promise)
    const controller = new AbortController()
    const mutation = runs.mutate(async () => {
      mutated = true
    }, controller.signal)

    controller.abort()
    await expect(mutation).rejects.toMatchObject({ name: "AbortError" })
    turn.resolve(undefined)
    await running
    await runs.mutate(async () => {})
    expect(mutated).toBe(false)
    await expect(runs.run("next", new AbortController().signal, async () => "ok")).resolves.toBe("ok")
  })

  test("holds serialization until a cancelled running mutation drains", async () => {
    const runs = new RuntimeRunCoordinator()
    const started = deferred<void>()
    const drained = deferred<void>()
    const events: string[] = []
    const controller = new AbortController()
    const mutation = runs.mutate(async () => {
      events.push("started")
      started.resolve(undefined)
      await drained.promise
      events.push("drained")
    }, controller.signal)

    await started.promise
    controller.abort()
    await expect(mutation).rejects.toMatchObject({ name: "AbortError" })
    await expect(runs.run("session", new AbortController().signal, async () => "unexpected")).rejects.toBeInstanceOf(
      RuntimeRunBusyError,
    )
    const trailing = runs.mutate(async () => events.push("trailing"))
    expect(events).toEqual(["started"])

    drained.resolve(undefined)
    await trailing
    expect(events).toEqual(["started", "drained", "trailing"])
    await expect(runs.run("next", new AbortController().signal, async () => "ok")).resolves.toBe("ok")
  })
})

function deferred<T>() {
  let resolve = (_value: T | PromiseLike<T>) => {}
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function waitFor(check: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return
    await Promise.resolve()
  }
  throw new Error("Condition was not reached")
}
