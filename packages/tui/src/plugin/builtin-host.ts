import type {
  TuiDispose,
  TuiPluginApi,
  TuiPluginInstallResult,
  TuiPluginMeta,
  TuiPluginStatus,
  TuiSlotPlugin,
} from "@opencode-ai/plugin/tui"
import type { TuiConfig } from "../config"
import { createBuiltinPlugins, type BuiltinTuiPlugin } from "../feature-plugins/builtins"
import { isRecord } from "../util/record"
import { createCommandShim } from "./command-shim"
import type { PluginRuntime, TuiPluginHost } from "./runtime"
import type { HostPluginApi, HostSlots } from "./slots"

export type BuiltinTuiPluginHostOptions = {
  experimentalEventSystem: boolean
  disabled?: readonly string[]
}

type PluginScope = {
  lifecycle: TuiPluginApi["lifecycle"]
  track: (dispose: (() => void) | undefined) => () => void
  dispose: () => Promise<void>
}

type PluginEntry = {
  plugin: BuiltinTuiPlugin
  meta: TuiPluginMeta
  enabled: boolean
  scope?: PluginScope
}

type RuntimeState = {
  api: HostPluginApi
  runtime: PluginRuntime
  slots: HostSlots
  dispose?: () => void
  plugins: PluginEntry[]
  pluginsByID: Map<string, PluginEntry>
  disposed: boolean
}

const KV_KEY = "plugin_enabled"
const INSTALL_UNSUPPORTED = "Plugin installation is not supported by the built-in plugin host."
const SCOPED_KEYMAP_METHODS = new Set<PropertyKey>([
  "acquireResource",
  "registerLayer",
  "registerLayerFields",
  "prependLayerBindingsTransformer",
  "appendLayerBindingsTransformer",
  "prependBindingTransformer",
  "appendBindingTransformer",
  "prependBindingParser",
  "appendBindingParser",
  "registerToken",
  "registerSequencePattern",
  "prependBindingExpander",
  "appendBindingExpander",
  "registerBindingFields",
  "registerCommandFields",
  "prependCommandTransformer",
  "appendCommandTransformer",
  "prependCommandResolver",
  "appendCommandResolver",
  "prependLayerAnalyzer",
  "appendLayerAnalyzer",
  "intercept",
  "on",
  "prependEventMatchResolver",
  "appendEventMatchResolver",
  "prependDisambiguationResolver",
  "appendDisambiguationResolver",
])

export function createBuiltinTuiPluginHost(options: BuiltinTuiPluginHostOptions): TuiPluginHost {
  let state: RuntimeState | undefined
  let started: Promise<void> | undefined

  return {
    start(input) {
      if (started) return started
      started = (async () => {
        const stamp = Date.now()
        const disabled = new Set(options.disabled)
        const plugins = createBuiltinPlugins(options)
          .filter((plugin) => !disabled.has(plugin.id))
          .map((plugin) => createPluginEntry(plugin, stamp))
        const next: RuntimeState = {
          api: input.api,
          runtime: input.runtime,
          slots: input.runtime.setupSlots(input.api),
          dispose: input.dispose,
          plugins,
          pluginsByID: new Map(plugins.map((plugin) => [plugin.plugin.id, plugin])),
          disposed: false,
        }
        if (next.pluginsByID.size !== plugins.length) throw new Error("Built-in TUI plugin IDs must be unique")

        state = next
        applyEnabledOverrides(next, input.config)
        input.runtime.update({
          commands: {
            activate(id) {
              return activatePluginByID(state === next ? next : undefined, id, true)
            },
            deactivate(id) {
              return deactivatePluginByID(state === next ? next : undefined, id, true)
            },
            async add() {
              return false
            },
            async install() {
              return unsupportedInstall()
            },
          },
          status: pluginStatus(next),
        })

        for (const plugin of next.plugins) {
          if (!plugin.enabled) continue
          await activatePluginEntry(next, plugin, false)
        }
        publishStatus(next)
      })()
      return started
    },
    async dispose() {
      const task = started
      if (task) {
        await task.catch((error) => {
          console.error("[tui.plugin] failed to finish loading built-in plugins during disposal", { error })
        })
      }
      started = undefined

      const next = state
      state = undefined
      if (!next) return
      next.disposed = true

      for (const plugin of [...next.plugins].reverse()) {
        await deactivatePluginEntry(next, plugin, false)
      }

      try {
        next.dispose?.()
      } finally {
        try {
          next.slots.dispose()
        } finally {
          next.runtime.clear()
        }
      }
    },
  }
}

function createPluginEntry(plugin: BuiltinTuiPlugin, stamp: number): PluginEntry {
  return {
    plugin,
    enabled: plugin.enabled ?? true,
    meta: {
      id: plugin.id,
      source: "internal",
      spec: plugin.id,
      target: plugin.id,
      state: "same",
      first_time: stamp,
      last_time: stamp,
      time_changed: stamp,
      load_count: 1,
      fingerprint: plugin.id,
    },
  }
}

function createPluginScope(id: string): PluginScope {
  const controller = new AbortController()
  let cleanups: { key: symbol; dispose: TuiDispose }[] = []
  let disposed = false

  const onDispose = (dispose: TuiDispose) => {
    if (disposed) return () => {}
    const key = Symbol()
    cleanups.push({ key, dispose })
    let dropped = false
    return () => {
      if (dropped) return
      dropped = true
      cleanups = cleanups.filter((item) => item.key !== key)
    }
  }

  const track = (dispose: (() => void) | undefined) => {
    if (!dispose) return () => {}
    let dropped = false
    let off = () => {}
    const wrapped = () => {
      if (dropped) return
      dropped = true
      off()
      dispose()
    }
    off = onDispose(wrapped)
    return wrapped
  }

  return {
    lifecycle: {
      signal: controller.signal,
      onDispose,
    },
    track,
    async dispose() {
      if (disposed) return
      disposed = true
      controller.abort()
      const queue = [...cleanups].reverse()
      cleanups = []
      for (const item of queue) {
        await Promise.resolve()
          .then(item.dispose)
          .catch((error) => {
            console.error("[tui.plugin] failed to clean up built-in plugin", { id, error })
          })
      }
    },
  }
}

function createScopedKeymap(keymap: TuiPluginApi["keymap"], scope: PluginScope): TuiPluginApi["keymap"] {
  const cache = new Map<PropertyKey, unknown>()
  return new Proxy(keymap, {
    get(target, property) {
      const value = Reflect.get(target, property, target)
      if (typeof value !== "function") return value
      if (cache.has(property)) return cache.get(property)
      const scoped = SCOPED_KEYMAP_METHODS.has(property)
        ? (...args: unknown[]) => {
            const dispose = (value as (...args: unknown[]) => unknown).apply(target, args)
            return scope.track(typeof dispose === "function" ? (dispose as () => void) : undefined)
          }
        : (...args: unknown[]) => (value as (...args: unknown[]) => unknown).apply(target, args)
      cache.set(property, scoped)
      return scoped
    },
  })
}

function createScopedAttention(attention: TuiPluginApi["attention"], scope: PluginScope): TuiPluginApi["attention"] {
  return {
    notify(input) {
      return attention.notify(input)
    },
    soundboard: {
      registerPack(pack) {
        return scope.track(attention.soundboard.registerPack(pack))
      },
      activate(id, options) {
        return attention.soundboard.activate(id, options)
      },
      current() {
        return attention.soundboard.current()
      },
      list() {
        return attention.soundboard.list()
      },
    },
  }
}

function createScopedMode(mode: TuiPluginApi["mode"], scope: PluginScope): TuiPluginApi["mode"] {
  return {
    current() {
      return mode.current()
    },
    push(value) {
      return scope.track(mode.push(value))
    },
  }
}

function pluginApi(state: RuntimeState, plugin: PluginEntry, scope: PluginScope): TuiPluginApi {
  const api = state.api
  const route: TuiPluginApi["route"] = {
    register(routes) {
      return scope.track(api.route.register(routes))
    },
    navigate(name, params) {
      api.route.navigate(name, params)
    },
    get current() {
      return api.route.current
    },
  }
  const event: TuiPluginApi["event"] = {
    on(type, handler) {
      return scope.track(api.event.on(type, handler))
    },
  }
  const keymap = createScopedKeymap(api.keymap, scope)
  let slotCount = 0
  const slots: TuiPluginApi["slots"] = {
    register(slot: TuiSlotPlugin) {
      const id = slotCount === 0 ? plugin.plugin.id : `${plugin.plugin.id}:${slotCount}`
      slotCount += 1
      scope.track(state.slots.register({ ...slot, id }))
      return id
    },
  }

  return {
    app: api.app,
    attention: createScopedAttention(api.attention, scope),
    command: createCommandShim(keymap, api.ui.dialog, api.tuiConfig.keybinds),
    keys: api.keys,
    keymap,
    mode: createScopedMode(api.mode, scope),
    route,
    ui: api.ui,
    tuiConfig: api.tuiConfig,
    kv: api.kv,
    state: api.state,
    theme: api.theme,
    get client() {
      return api.client
    },
    event,
    renderer: api.renderer,
    slots,
    plugins: {
      list() {
        return pluginStatus(state)
      },
      activate(id) {
        return activatePluginByID(state, id, true)
      },
      deactivate(id) {
        return deactivatePluginByID(state, id, true)
      },
      async add() {
        return false
      },
      async install() {
        return unsupportedInstall()
      },
    },
    lifecycle: scope.lifecycle,
  }
}

async function activatePluginByID(state: RuntimeState | undefined, id: string, persist: boolean) {
  if (!state || state.disposed) return false
  const plugin = state.pluginsByID.get(id)
  if (!plugin) return false
  return activatePluginEntry(state, plugin, persist)
}

async function deactivatePluginByID(state: RuntimeState | undefined, id: string, persist: boolean) {
  if (!state || state.disposed) return false
  const plugin = state.pluginsByID.get(id)
  if (!plugin) return false
  return deactivatePluginEntry(state, plugin, persist)
}

async function activatePluginEntry(state: RuntimeState, plugin: PluginEntry, persist: boolean) {
  if (state.disposed) return false
  plugin.enabled = true
  if (persist) writeEnabledState(state.api, plugin.plugin.id, true)
  if (plugin.scope) {
    publishStatus(state)
    return true
  }

  const scope = createPluginScope(plugin.plugin.id)
  const ok = await Promise.resolve()
    .then(() => plugin.plugin.tui(pluginApi(state, plugin, scope), undefined, plugin.meta))
    .then(
      () => true,
      (error) => {
        console.error("[tui.plugin] failed to initialize built-in plugin", { id: plugin.plugin.id, error })
        return false
      },
    )

  if (!ok) {
    await scope.dispose()
    publishStatus(state)
    return false
  }
  if (!plugin.enabled || state.disposed) {
    await scope.dispose()
    publishStatus(state)
    return true
  }

  plugin.scope = scope
  publishStatus(state)
  return true
}

async function deactivatePluginEntry(state: RuntimeState, plugin: PluginEntry, persist: boolean) {
  plugin.enabled = false
  if (persist) writeEnabledState(state.api, plugin.plugin.id, false)
  if (!plugin.scope) {
    publishStatus(state)
    return true
  }

  const scope = plugin.scope
  plugin.scope = undefined
  await scope.dispose()
  publishStatus(state)
  return true
}

function applyEnabledOverrides(state: RuntimeState, config: TuiConfig.Resolved) {
  const enabled = {
    ...readEnabledMap(config.plugin_enabled),
    ...readEnabledMap(state.api.kv.get(KV_KEY, {})),
  }
  for (const plugin of state.plugins) {
    const override = enabled[plugin.plugin.id]
    if (override === undefined) continue
    plugin.enabled = override
  }
}

function readEnabledMap(value: unknown) {
  if (!isRecord(value)) return {}
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"),
  )
}

function writeEnabledState(api: HostPluginApi, id: string, enabled: boolean) {
  api.kv.set(KV_KEY, {
    ...readEnabledMap(api.kv.get(KV_KEY, {})),
    [id]: enabled,
  })
}

function pluginStatus(state: RuntimeState): TuiPluginStatus[] {
  return state.plugins.map((plugin) => ({
    id: plugin.plugin.id,
    source: "internal",
    spec: plugin.plugin.id,
    target: plugin.plugin.id,
    enabled: plugin.enabled,
    active: plugin.scope !== undefined,
  }))
}

function publishStatus(state: RuntimeState) {
  state.runtime.update({ status: pluginStatus(state) })
}

function unsupportedInstall(): TuiPluginInstallResult {
  return {
    ok: false,
    message: INSTALL_UNSUPPORTED,
  }
}
