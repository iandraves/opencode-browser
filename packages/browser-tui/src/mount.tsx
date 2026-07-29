import { TuiApplication } from "@opencode-ai/tui/application"
import { TuiConfig } from "@opencode-ai/tui/config"
import { createBuiltinTuiPluginHost } from "@opencode-ai/tui/plugin/builtin-host"
import { createPluginRuntime, type TuiPluginHost } from "@opencode-ai/tui/plugin/runtime"
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { render } from "@opentui/solid"
import { persistence } from "./persistence"
import { createBrowserRenderer } from "./renderer/core-next"
import { directory, events, runtimeFetch } from "./runtime"
import { registerOpencodeKeymap } from "@opencode-ai/tui/keymap"
import { browserWorkspaceCommands } from "./workspace"
import { browserCommandCommands } from "./command"

const root = document.getElementById("opencode")
if (!root) throw new Error("OpenCode mount element is missing")

await persistence.readText("/state/kv.json").catch(() => persistence.writeText("/state/kv.json", "{}"))
await document.fonts.ready

const renderer = createBrowserRenderer(root)
root.dataset.opencodeStage = "renderer"
const config = TuiConfig.resolve({ plugin_enabled: {} }, { terminalSuspend: false })
const keymap = createDefaultOpenTuiKeymap(renderer as never)
const unregisterKeymap = registerOpencodeKeymap(keymap, renderer as never, config)
const pluginRuntime = createPluginRuntime()
const builtinHost = createBuiltinTuiPluginHost({
  experimentalEventSystem: false,
  disabled: ["internal:sidebar-lsp"],
})
let disposeCommands = () => {}
const pluginHost: TuiPluginHost = {
  async start(input) {
    root.dataset.opencodeStage = "plugins"
    disposeCommands()
    await builtinHost.start(input)
    disposeCommands =
      input.api.command?.register(() => [
        ...browserCommandCommands(input.api),
        ...browserWorkspaceCommands(input.api),
      ]) ?? (() => {})
  },
  async dispose() {
    disposeCommands()
    disposeCommands = () => {}
    await builtinHost.dispose()
  },
}

renderer.once("destroy", () => {
  unregisterKeymap()
  void pluginHost.dispose()
})

await render(() => {
  root.dataset.opencodeStage = "application"
  return (
    <TuiApplication
      url="https://opencode.browser"
      directory={directory}
      args={{}}
      config={config}
      fetch={runtimeFetch}
      events={events}
      pluginRuntime={pluginRuntime}
      pluginHost={pluginHost}
      keymap={keymap}
      mode={matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"}
      paths={{
        cwd: directory,
        home: "/home/browser",
        state: "/state",
        worktree: "/worktree",
      }}
      terminal={{ platform: "browser" }}
      startup={{ skipInitialLoading: false }}
      clipboard={{
        async read() {
          const data = await navigator.clipboard.readText()
          return data ? { data, mime: "text/plain" } : undefined
        },
        write(text) {
          return navigator.clipboard.writeText(text)
        },
      }}
      themeSource={{
        async discover() {
          return {}
        },
      }}
      persistence={persistence}
      host={{
        build: { version: "1.18.5-browser", channel: "browser" },
        capabilities: {
          disableCopyOnSelect: true,
          disableTerminalTitle: false,
          workspaces: false,
          showTimeToFirstDraw: false,
          shell: false,
          advancedSessionActions: false,
          promptWhileBusy: false,
          appExit: false,
          cursorBlinking: true,
          interactivePermissions: false,
          nativeSelection: true,
          fullSessionHistory: true,
        },
        system: {
          os: navigator.platform,
          terminal: navigator.userAgent,
        },
        openUrl(url) {
          window.open(url, "_blank", "noopener,noreferrer")
        },
        issueUrl: "https://github.com/iandraves/opencode-browser/issues/new?template=bug-report.yml",
        async editText(input) {
          return window.prompt("Edit prompt", input.value) ?? undefined
        },
        async writeTextFile(filePath, content) {
          const anchor = document.createElement("a")
          anchor.href = URL.createObjectURL(new Blob([content], { type: "text/markdown" }))
          anchor.download = filePath.replaceAll("\\", "/").split("/").at(-1) ?? "opencode-export.md"
          anchor.click()
          setTimeout(() => URL.revokeObjectURL(anchor.href), 0)
        },
        normalizePath(input) {
          return input.replaceAll("\\", "/")
        },
      }}
      exit={() => renderer.destroy()}
      setEpilogue={() => {}}
    />
  )
}, renderer as never)
