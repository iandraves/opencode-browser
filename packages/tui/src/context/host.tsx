import { createSimpleContext } from "./helper"

export type TuiHost = Readonly<{
  build: Readonly<{
    version: string
    channel: string
  }>
  capabilities: Readonly<{
    disableCopyOnSelect: boolean
    disableTerminalTitle: boolean
    workspaces: boolean
    showTimeToFirstDraw: boolean
    shell: boolean
    advancedSessionActions: boolean
    promptWhileBusy: boolean
    appExit: boolean
    cursorBlinking: boolean
    interactivePermissions: boolean
    nativeSelection: boolean
    fullSessionHistory: boolean
  }>
  system: Readonly<{
    os: string
    terminal: string
  }>
  localFiles?: Readonly<{
    readText(path: string): Promise<string>
    readBytes(path: string): Promise<Uint8Array>
    mime(path: string): Promise<string>
  }>
  openUrl(url: string): void
  issueUrl?: string
  editText?(input: { value: string; cwd?: string }): Promise<string | undefined>
  writeTextFile?(filePath: string, content: string): Promise<void>
  normalizePath?(input: string, platform: string): string
  suspendTerminal?(): void
}>

export const { use: useTuiHost, provider: TuiHostProvider } = createSimpleContext({
  name: "TuiHost",
  init: (props: { value: TuiHost }) => props.value,
})
