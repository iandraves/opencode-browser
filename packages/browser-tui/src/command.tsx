import type { TuiCommand, TuiDialogStack, TuiPluginApi } from "@opencode-ai/plugin/tui"
import { TextAttributes, type BoxRenderable, type ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { parseBrowserCommandLine } from "./command-line"
import { safeCommandOutputText } from "./command-display"
import type { BrowserCommandResultV1 } from "./runtime/command"
import { runBrowserCommandV1 } from "./runtime"

export function browserCommandCommands(api: TuiPluginApi): TuiCommand[] {
  return [
    {
      title: "Run read-only browser command",
      description: "Run a workspace Python file or constrained ripgrep search",
      category: "Browser",
      value: "browser.command.run",
      slash: { name: "command" },
      onSelect(dialog) {
        showCommandPrompt(api, dialog ?? api.ui.dialog)
      },
    },
  ]
}

function showCommandPrompt(api: TuiPluginApi, dialog: TuiDialogStack, value = "") {
  dialog.replace(() => (
    <api.ui.DialogPrompt
      title="Read-only browser command"
      value={value}
      placeholder='python scripts/check.py "argument"'
      description={() => (
        <box gap={1}>
          <text fg={api.theme.current.textMuted}>python &lt;workspace-file.py&gt; [args...]</text>
          <text fg={api.theme.current.textMuted}>rg [-i|-s|-S] [-F] [-w|-x] [-m count] pattern [path...]</text>
        </box>
      )}
      onConfirm={(line) => {
        let input
        try {
          input = parseBrowserCommandLine(line)
        } catch (error) {
          api.ui.toast({ variant: "error", message: error instanceof Error ? error.message : String(error) })
          return
        }
        const controller = new AbortController()
        let running = true
        dialog.replace(
          () => (
            <api.ui.DialogPrompt
              title="Read-only browser command"
              value={line}
              busy
              busyText={`Running ${input.command} in a fresh read-only worker...`}
            />
          ),
          () => {
            if (running) controller.abort()
          },
        )
        void runBrowserCommandV1(input, controller.signal).then(
          (result) => {
            running = false
            showCommandResult(api, dialog, result)
          },
          (error: unknown) => {
            running = false
            if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return
            dialog.replace(() => (
              <api.ui.DialogAlert
                title="Browser command failed"
                message={error instanceof Error ? error.message : String(error)}
              />
            ))
          },
        )
      }}
    />
  ))
}

function showCommandResult(api: TuiPluginApi, dialog: TuiDialogStack, result: BrowserCommandResultV1) {
  dialog.replace(() => <CommandResult api={api} dialog={dialog} result={result} />)
  dialog.setSize("xlarge")
}

function CommandResult(props: { api: TuiPluginApi; dialog: TuiDialogStack; result: BrowserCommandResultV1 }) {
  const terminal = useTerminalDimensions()
  const output = commandOutput(props.result)
  let scroll: ScrollBoxRenderable | undefined
  const label = `${props.result.command} command completed with exit code ${props.result.exitCode}${props.result.truncated ? "; output truncated" : ""}`
  const resultRef = (element: BoxRenderable) => {
    const node = Reflect.get(element, "element")
    if (node instanceof HTMLElement) {
      node.setAttribute("role", "region")
      node.setAttribute("aria-label", label)
      node.setAttribute("aria-live", "polite")
    }
    queueMicrotask(() => {
      if (!element.isDestroyed) element.focus()
    })
  }
  useKeyboard((event) => {
    const current = scroll
    if (!current) return
    const run = (action: () => void) => {
      event.preventDefault()
      event.stopPropagation()
      action()
    }
    if (event.name === "up") return run(() => current.scrollBy(-1))
    if (event.name === "down") return run(() => current.scrollBy(1))
    if (event.name === "pageup") return run(() => current.scrollBy(-current.height))
    if (event.name === "pagedown") return run(() => current.scrollBy(current.height))
    if (event.name === "home") return run(() => current.scrollTo(0))
    if (event.name === "end") return run(() => current.scrollTo(current.scrollHeight))
  })
  return (
    <box ref={resultRef} focusable paddingLeft={2} paddingRight={2} paddingBottom={1} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text
          attributes={TextAttributes.BOLD}
          fg={props.result.exitCode === 0 ? props.api.theme.current.success : props.api.theme.current.error}
        >
          {props.result.command} exited {props.result.exitCode}
          {props.result.truncated ? " (truncated)" : ""}
        </text>
        <text fg={props.api.theme.current.textMuted} onMouseUp={() => props.dialog.clear()}>
          esc
        </text>
      </box>
      <box
        height={Math.max(4, Math.min(20, terminal().height - 13))}
        border
        borderStyle="rounded"
        borderColor={props.api.theme.current.borderSubtle}
        paddingLeft={1}
        paddingRight={1}
      >
        <scrollbox
          ref={(element: ScrollBoxRenderable) => (scroll = element)}
          flexGrow={1}
          scrollbarOptions={{ visible: true }}
        >
          <text fg={props.api.theme.current.text} wrapMode="char">
            {output}
          </text>
        </scrollbox>
      </box>
      <text fg={props.api.theme.current.textMuted}>↑↓ scroll · pgup/pgdn · home/end</text>
      <text fg={props.api.theme.current.textMuted}>Read-only snapshot; no workspace changes were persisted.</text>
    </box>
  )
}

function commandOutput(result: BrowserCommandResultV1) {
  const sections = [
    result.stdout ? safeCommandOutputText(result.stdout) : "",
    result.stderr ? `${result.stdout ? "\n" : ""}stderr:\n${safeCommandOutputText(result.stderr)}` : "",
  ].filter(Boolean)
  return sections.join("") || "(no output)"
}
