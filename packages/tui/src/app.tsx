import { Deferred, Effect } from "effect"
import { createCliRenderer } from "@opentui/core"
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { render } from "@opentui/solid"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Global } from "@opencode-ai/core/global"
import { InstallationChannel, InstallationVersion } from "@opencode-ai/core/installation/version"
import { TuiApplication } from "./application"
import { createPluginRuntime, type TuiPluginHost } from "./plugin/runtime"
import { registerOpencodeKeymap } from "./keymap"
import { win32DisableProcessedInput, win32FlushInputBuffer } from "./terminal-win32"
import { destroyRenderer } from "./util/renderer"
import { cliErrorMessage, errorFormat } from "./util/error"
import { dispose, loadSoundFile, play } from "./audio"
import type { Args } from "./context/args"
import type { TuiConfig } from "./config"
import type { EventSource } from "./context/sdk"
import open from "open"
import { describeOS, describeTerminal } from "./util/system"
import { read, write } from "./clipboard"
import { editorIntegration } from "./editor"
import { openEditor } from "./editor"
import { themeSource } from "./context/theme-native"
import { persistence } from "./persistence-native"
import path from "node:path"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { normalizePath } from "./util/path"
import { localAttachmentMime } from "./component/prompt/local-attachment"

export type TuiInput = {
  url: string
  args: Args
  config: TuiConfig.Resolved
  onSnapshot?: () => Promise<string[]>
  directory?: string
  fetch?: typeof fetch
  headers?: RequestInit["headers"]
  events?: EventSource
  pluginHost: TuiPluginHost
}

export const run = Effect.fn("Tui.run")(function* (input: TuiInput) {
  const global = yield* Global.Service
  const exit = { epilogue: undefined as string | undefined, reason: undefined as unknown }
  const result = yield* Effect.scoped(
    Effect.gen(function* () {
      const renderer = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () =>
            createCliRenderer({
              externalOutputMode: "passthrough",
              targetFps: 60,
              gatherStats: false,
              exitOnCtrlC: false,
              useKittyKeyboard: {},
              autoFocus: false,
              openConsoleOnError: false,
              useMouse: !Flag.OPENCODE_DISABLE_MOUSE && input.config.mouse,
              consoleOptions: {
                keyBindings: [{ name: "y", ctrl: true, action: "copy-selection" }],
              },
            }),
          catch: (error) => (error instanceof Error ? error : new Error(String(error))),
        }),
        (renderer) =>
          Effect.sync(() => {
            destroyRenderer(renderer)
          }),
      )
      win32DisableProcessedInput()
      const keymap = createDefaultOpenTuiKeymap(renderer)
      yield* Effect.acquireRelease(
        Effect.sync(() => registerOpencodeKeymap(keymap, renderer, input.config)),
        (unregister) => Effect.sync(unregister),
      )
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          try {
            await input.pluginHost.dispose()
          } catch (error) {
            console.error("Failed to dispose TUI plugins", error)
          }
        }),
      )
      yield* Effect.addFinalizer(() => Effect.sync(dispose))
      const shutdown = yield* Deferred.make<unknown>()
      const onSighup = () => destroyRenderer(renderer)
      yield* Effect.acquireRelease(
        Effect.sync(() => process.on("SIGHUP", onSighup)),
        () => Effect.sync(() => process.off("SIGHUP", onSighup)),
      )
      renderer.once("destroy", () => Deferred.doneUnsafe(shutdown, Effect.void))
      const pluginRuntime = createPluginRuntime()

      yield* Effect.tryPromise(async () => {
        // Prewarm palette before ThemeProvider mounts so `system` theme avoids a first-paint fallback flash.
        void renderer.getPalette({ size: 16 }).catch(() => undefined)
        const mode = (await renderer.waitForThemeMode(1000)) ?? "dark"
        if (renderer.isDestroyed) return

        await render(
          () => (
            <TuiApplication
              {...input}
              keymap={keymap}
              pluginRuntime={pluginRuntime}
              mode={mode}
              paths={{
                cwd: process.cwd(),
                home: global.home,
                state: global.state,
                worktree: global.data + "/worktree",
              }}
              terminal={{
                platform: process.platform,
                multiplexer: process.env.TMUX ? "tmux" : process.env.STY ? "screen" : undefined,
                displayServer: process.env.WAYLAND_DISPLAY ? "wayland" : process.env.DISPLAY ? "x11" : undefined,
              }}
              startup={{
                initialRoute: process.env.OPENCODE_ROUTE ? JSON.parse(process.env.OPENCODE_ROUTE) : undefined,
                skipInitialLoading: Boolean(process.env.OPENCODE_FAST_BOOT),
              }}
              clipboard={{ read, write }}
              editorIntegration={editorIntegration}
              editorEnvironment={{
                claudeCodeSsePort: process.env.CLAUDE_CODE_SSE_PORT,
                opencodeEditorSsePort: process.env.OPENCODE_EDITOR_SSE_PORT,
                zedTerm: process.env.ZED_TERM,
                termProgram: process.env.TERM_PROGRAM,
              }}
              themeSource={themeSource}
              persistence={persistence}
              attentionAudio={{ loadSoundFile, play }}
              exit={(reason) => {
                if (renderer.isDestroyed) return
                exit.reason = reason
                destroyRenderer(renderer)
              }}
              setEpilogue={(value) => (exit.epilogue = value)}
              host={{
                build: {
                  version: InstallationVersion,
                  channel: InstallationChannel,
                },
                capabilities: {
                  disableCopyOnSelect: Flag.OPENCODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT,
                  disableTerminalTitle: Flag.OPENCODE_DISABLE_TERMINAL_TITLE,
                  workspaces: Flag.OPENCODE_EXPERIMENTAL_WORKSPACES,
                  showTimeToFirstDraw: Flag.OPENCODE_SHOW_TTFD,
                  shell: true,
                  advancedSessionActions: true,
                  promptWhileBusy: true,
                  appExit: true,
                  cursorBlinking: false,
                  interactivePermissions: true,
                  nativeSelection: false,
                  fullSessionHistory: false,
                },
                system: {
                  os: describeOS(),
                  terminal: describeTerminal(),
                },
                localFiles: {
                  readText: (filePath) => readFile(filePath, "utf8"),
                  readBytes: (filePath) => readFile(filePath),
                  mime: async (filePath) => localAttachmentMime(filePath),
                },
                openUrl(url) {
                  void open(url).catch(() => {})
                },
                editText(input) {
                  return openEditor({ ...input, renderer })
                },
                async writeTextFile(filePath, content) {
                  await mkdir(path.dirname(filePath), { recursive: true })
                  await writeFile(filePath, content)
                },
                normalizePath,
                suspendTerminal:
                  process.platform === "win32"
                    ? undefined
                    : () => {
                        renderer.suspend()
                        process.once("SIGCONT", () => renderer.resume())
                        process.kill(0, "SIGTSTP")
                      },
              }}
            />
          ),
          renderer,
        )
      })
      yield* Deferred.await(shutdown)
      return { epilogue: exit.epilogue, reason: exit.reason }
    }),
  )
  yield* Effect.sync(() => {
    win32FlushInputBuffer()
    if (result.reason !== undefined)
      process.stderr.write((cliErrorMessage(result.reason) ?? errorFormat(result.reason)) + "\n")
    if (result.epilogue) process.stdout.write(result.epilogue + "\n")
  })
})
