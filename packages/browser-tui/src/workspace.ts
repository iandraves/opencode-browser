import type { TuiCommand, TuiPluginApi } from "@opencode-ai/plugin/tui"
import { runtimeFetch } from "./runtime"
import { assertWorkspaceBundleSize, createWorkspaceBundle, readTextFiles } from "./workspace-import"

export function browserWorkspaceCommands(api: TuiPluginApi): TuiCommand[] {
  return [
    {
      title: "Import folder into browser workspace",
      description: "Replace /workspace with UTF-8 files from a local folder",
      category: "Browser",
      value: "browser.workspace.import-folder",
      slash: { name: "workspace-import" },
      async onSelect(dialog) {
        dialog?.clear()
        const selected = await selectFiles({ directory: true })
        if (!selected) return
        const imported = await readTextFiles(selected)
        if (!imported.files.length) {
          api.ui.toast({
            variant: "warning",
            message: "No UTF-8 text files were imported; the workspace was not changed",
          })
          return
        }
        await replaceWorkspace(imported.files)
        api.ui.toast({
          variant: "success",
          message: `Imported ${imported.files.length} files${imported.skipped ? `; skipped ${imported.skipped} non-text or oversized files` : ""}`,
        })
      },
    },
    {
      title: "Import browser workspace bundle",
      description: "Restore a previously exported OpenCode browser workspace",
      category: "Browser",
      value: "browser.workspace.import-bundle",
      async onSelect(dialog) {
        dialog?.clear()
        const selected = await selectFiles({ accept: "application/json,.json" })
        const file = selected?.[0]
        if (!file) return
        assertWorkspaceBundleSize(file)
        const count = await replaceWorkspaceBundle(file)
        api.ui.toast({ variant: "success", message: `Imported ${count} workspace files` })
      },
    },
    {
      title: "Export browser workspace",
      description: "Download /workspace as a portable JSON bundle",
      category: "Browser",
      value: "browser.workspace.export",
      slash: { name: "workspace-export" },
      async onSelect(dialog) {
        dialog?.clear()
        const response = await runtimeFetch("https://opencode.browser/browser/workspace")
        if (!response.ok) throw new Error("Failed to read the browser workspace")
        const url = URL.createObjectURL(await response.blob())
        const anchor = document.createElement("a")
        anchor.href = url
        anchor.download = "opencode-workspace.json"
        anchor.click()
        setTimeout(() => URL.revokeObjectURL(url), 0)
        api.ui.toast({
          variant: "success",
          message: `Exported ${Number(response.headers.get("x-opencode-file-count") ?? 0)} workspace files`,
        })
      },
    },
  ]
}

async function replaceWorkspace(files: { path: string; content: string }[]) {
  await replaceWorkspaceBundle(createWorkspaceBundle(files))
}

async function replaceWorkspaceBundle(bundle: Blob) {
  const response = await runtimeFetch("https://opencode.browser/browser/workspace", {
    method: "PUT",
    headers: { "content-type": "application/vnd.opencode.workspace+json" },
    body: bundle,
  })
  if (response.ok) return ((await response.json()) as { count: number }).count
  const detail = (await response.json().catch(() => undefined)) as { message?: string } | undefined
  throw new Error(detail?.message ?? "Failed to import the browser workspace")
}

function selectFiles(options: { directory?: boolean; accept?: string }) {
  return new Promise<File[] | undefined>((resolve) => {
    const input = document.createElement("input")
    input.type = "file"
    input.multiple = Boolean(options.directory)
    input.accept = options.accept ?? ""
    input.hidden = true
    if (options.directory) input.setAttribute("webkitdirectory", "")
    const finish = (files?: File[]) => {
      input.remove()
      resolve(files)
    }
    input.addEventListener("change", () => finish(input.files ? [...input.files] : undefined), { once: true })
    input.addEventListener("cancel", () => finish(), { once: true })
    document.body.append(input)
    input.click()
  })
}
