/** @jsxImportSource @opentui/solid */
import {
  TuiPathsProvider,
  TuiStartupProvider,
  TuiTerminalEnvironmentProvider,
  type TuiPaths,
} from "../../src/context/runtime"
import { TuiHostProvider, type TuiHost } from "../../src/context/host"
import { TuiPersistenceProvider, type TuiPersistence } from "../../src/context/persistence"
import { persistence } from "../../src/persistence-native"
import type { ParentProps } from "solid-js"

const host: TuiHost = {
  build: { version: "test", channel: "test" },
  capabilities: {
    disableCopyOnSelect: false,
    disableTerminalTitle: false,
    workspaces: false,
    showTimeToFirstDraw: false,
    shell: true,
    advancedSessionActions: true,
    promptWhileBusy: true,
    appExit: true,
    cursorBlinking: false,
    interactivePermissions: true,
    nativeSelection: false,
    fullSessionHistory: false,
  },
  system: { os: "test", terminal: "test" },
  openUrl() {},
  normalizePath(input) {
    return input.replaceAll("\\", "/")
  },
}

export function TestTuiContexts(
  props: ParentProps<{
    cwd?: string
    directory?: string
    paths?: Partial<TuiPaths>
    host?: TuiHost
    persistence?: TuiPersistence
  }>,
) {
  return (
    <TuiHostProvider value={props.host ?? host}>
      <TuiPersistenceProvider value={props.persistence ?? persistence}>
        <TuiPathsProvider
          value={{
            cwd: props.cwd ?? props.directory ?? "/tmp/opencode/packages/tui",
            home: "/tmp/opencode/home",
            state: "/tmp/opencode/state",
            worktree: "/tmp/opencode",
            ...props.paths,
          }}
        >
          <TuiTerminalEnvironmentProvider value={{ platform: "linux" }}>
            <TuiStartupProvider value={{ skipInitialLoading: false }}>{props.children}</TuiStartupProvider>
          </TuiTerminalEnvironmentProvider>
        </TuiPathsProvider>
      </TuiPersistenceProvider>
    </TuiHostProvider>
  )
}
