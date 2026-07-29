import { expect, test } from "bun:test"
import type { TuiPluginApi, TuiPluginStatus } from "@opencode-ai/plugin/tui"
import { createBuiltinPlugins } from "../../src/feature-plugins/builtins"
import { createBuiltinTuiPluginHost } from "../../src/plugin/builtin-host"
import type { PluginRuntime, PluginRuntimeCommands } from "../../src/plugin/runtime"
import type { HostSlotPlugin } from "../../src/plugin/slots"
import { createTuiPluginApi } from "../fixture/tui-plugin"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"

type Log = {
  registrations: string[]
  disposals: string[]
}

function resource(log: Log, label: string) {
  log.registrations.push(label)
  let active = true
  return () => {
    if (!active) return
    active = false
    log.disposals.push(label)
  }
}

function createApi(log: Log) {
  const keymap = {
    registerLayer(layer: unknown) {
      const command = (layer as { commands?: ReadonlyArray<{ name?: string }> }).commands?.[0]?.name ?? "unknown"
      return resource(log, `keymap:${command}`)
    },
  } as unknown as TuiPluginApi["keymap"]
  const event = {
    on(type: string) {
      return resource(log, `event:${type}`)
    },
  } as TuiPluginApi["event"]
  const api = createTuiPluginApi({
    keymap,
    event,
    attention: {
      soundboard: {
        registerPack(pack) {
          return resource(log, `sound:${pack.id}`)
        },
        activate() {
          return false
        },
        current() {
          return "default"
        },
        list() {
          return []
        },
      },
    },
  })
  const route: TuiPluginApi["route"] = {
    register(routes) {
      return resource(log, `route:${routes.map((item) => item.name).join(",")}`)
    },
    navigate() {},
    get current() {
      return { name: "home" }
    },
  }
  const modes: string[] = []

  Object.assign(api, {
    app: { version: "test" },
    keys: {
      formatSequence() {
        return ""
      },
      formatBindings() {
        return undefined
      },
    },
    mode: {
      current() {
        return modes.at(-1) ?? "normal"
      },
      push(mode: string) {
        modes.push(mode)
        const dispose = resource(log, `mode:${mode}`)
        return () => {
          dispose()
          const index = modes.lastIndexOf(mode)
          if (index !== -1) modes.splice(index, 1)
        }
      },
    },
    route,
    renderer: {},
  })
  return api
}

function createRuntime(log: Log) {
  const view: {
    commands?: PluginRuntimeCommands
    status: ReadonlyArray<TuiPluginStatus>
    setupSlots: number
  } = {
    status: [],
    setupSlots: 0,
  }
  const activeSlots = new Set<string>()
  const runtime = {
    update(input: { commands?: PluginRuntimeCommands; status?: ReadonlyArray<TuiPluginStatus> }) {
      if (input.commands) view.commands = input.commands
      if (input.status) view.status = input.status
    },
    setupSlots() {
      view.setupSlots += 1
      return {
        register(plugin: HostSlotPlugin) {
          if (activeSlots.has(plugin.id)) throw new Error(`Duplicate active slot plugin ID: ${plugin.id}`)
          activeSlots.add(plugin.id)
          const dispose = resource(log, `slot:${plugin.id}`)
          return () => {
            activeSlots.delete(plugin.id)
            dispose()
          }
        },
        dispose() {
          log.disposals.push("slots:dispose")
        },
      }
    },
    clear() {
      view.commands = undefined
      view.status = []
      log.disposals.push("runtime:clear")
    },
  } as unknown as PluginRuntime
  return { runtime, view }
}

test("activates real built-ins sequentially and disposes scoped resources in reverse", async () => {
  const log: Log = { registrations: [], disposals: [] }
  const api = createApi(log)
  const runtime = createRuntime(log)
  const host = createBuiltinTuiPluginHost({ experimentalEventSystem: false })

  await host.start({
    api,
    config: createTuiResolvedConfig(),
    runtime: runtime.runtime,
    dispose() {
      log.disposals.push("host:dispose")
    },
  })

  expect(runtime.view.setupSlots).toBe(1)
  expect(runtime.view.status.map((item) => item.id)).toEqual(
    createBuiltinPlugins({ experimentalEventSystem: false }).map((item) => item.id),
  )
  expect(runtime.view.status.find((item) => item.id === "which-key")).toMatchObject({ enabled: false, active: false })
  expect(log.registrations).toEqual([
    "slot:internal:home-footer",
    "slot:internal:home-tips",
    "slot:internal:sidebar-context",
    "slot:internal:sidebar-mcp",
    "slot:internal:sidebar-lsp",
    "slot:internal:sidebar-todo",
    "slot:internal:sidebar-files",
    "slot:internal:sidebar-footer",
    "event:question.asked",
    "event:question.replied",
    "event:question.rejected",
    "event:permission.asked",
    "event:permission.replied",
    "event:session.status",
    "event:session.error",
    "keymap:plugins.list",
    "route:diff",
    "keymap:diff.open",
  ])

  const commands = runtime.view.commands
  expect(commands).toBeDefined()
  expect(await commands!.add("example")).toBe(false)
  expect(await commands!.install("example")).toEqual({
    ok: false,
    message: "Plugin installation is not supported by the built-in plugin host.",
  })
  expect(await commands!.activate("missing")).toBe(false)

  expect(await commands!.activate("which-key")).toBe(true)
  expect(log.registrations.slice(-2)).toEqual(["keymap:which-key.toggle", "slot:which-key"])
  expect(runtime.view.status.find((item) => item.id === "which-key")).toMatchObject({ enabled: true, active: true })

  const toggleDisposals = log.disposals.length
  expect(await commands!.deactivate("which-key")).toBe(true)
  expect(log.disposals.slice(toggleDisposals)).toEqual(["slot:which-key", "keymap:which-key.toggle"])
  expect(runtime.view.status.find((item) => item.id === "which-key")).toMatchObject({ enabled: false, active: false })

  const shutdownDisposals = log.disposals.length
  await host.dispose()
  const shutdown = log.disposals.slice(shutdownDisposals)
  expect(shutdown.slice(0, 2)).toEqual(["keymap:diff.open", "route:diff"])
  expect(shutdown.slice(-4)).toEqual(["slot:internal:home-footer", "host:dispose", "slots:dispose", "runtime:clear"])
})

test("omits host-disabled built-ins even when persisted state enables them", async () => {
  const log: Log = { registrations: [], disposals: [] }
  const api = createApi(log)
  const runtime = createRuntime(log)
  const host = createBuiltinTuiPluginHost({
    experimentalEventSystem: false,
    disabled: ["internal:sidebar-lsp"],
  })
  api.kv.set("plugin_enabled", { "internal:sidebar-lsp": true })

  await host.start({ api, config: createTuiResolvedConfig(), runtime: runtime.runtime })

  expect(runtime.view.status.some((item) => item.id === "internal:sidebar-lsp")).toBe(false)
  expect(log.registrations).not.toContain("slot:internal:sidebar-lsp")
  expect(await runtime.view.commands!.activate("internal:sidebar-lsp")).toBe(false)
  await host.dispose()
})

test("KV enabled state overrides config and manual toggles persist", async () => {
  const ids = createBuiltinPlugins({ experimentalEventSystem: false }).map((plugin) => plugin.id)
  const plugin_enabled = Object.fromEntries(ids.map((id) => [id, false]))
  const log: Log = { registrations: [], disposals: [] }
  const api = createApi(log)
  const runtime = createRuntime(log)
  const host = createBuiltinTuiPluginHost({ experimentalEventSystem: false })
  api.kv.set("plugin_enabled", { "internal:notifications": true })

  await host.start({
    api,
    config: createTuiResolvedConfig({ plugin_enabled }),
    runtime: runtime.runtime,
  })

  expect(runtime.view.status.filter((item) => item.active).map((item) => item.id)).toEqual(["internal:notifications"])
  expect(log.registrations.every((item) => item.startsWith("event:"))).toBe(true)

  const commands = runtime.view.commands!
  expect(await commands.activate("internal:home-footer")).toBe(true)
  expect(api.kv.get("plugin_enabled", {})).toEqual({
    "internal:notifications": true,
    "internal:home-footer": true,
  })
  expect(runtime.view.status.find((item) => item.id === "internal:home-footer")).toMatchObject({
    enabled: true,
    active: true,
  })

  expect(await commands.deactivate("internal:home-footer")).toBe(true)
  expect(api.kv.get("plugin_enabled", {})).toEqual({
    "internal:notifications": true,
    "internal:home-footer": false,
  })

  await host.dispose()
})
