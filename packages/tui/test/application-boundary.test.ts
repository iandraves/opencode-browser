import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join, resolve } from "node:path"

const directory = resolve(import.meta.dir, "..")

test("the hosted application excludes native lifecycle and Core modules", async () => {
  const temporary = await mkdtemp(join(import.meta.dir, ".application-boundary-"))
  const entrypoint = join(temporary, "index.ts")
  const metafile = join(temporary, "meta.json")

  try {
    await Bun.write(entrypoint, 'export * from "@opencode-ai/tui/application"')
    const child = Bun.spawn(
      [
        process.execPath,
        "build",
        entrypoint,
        "--target=browser",
        "--format=esm",
        "--packages=bundle",
        "--external=@opentui/core",
        "--external=@opentui/core/*",
        "--external=@opentui/solid",
        "--external=@opentui/keymap",
        "--external=@opentui/keymap/*",
        `--metafile=${metafile}`,
        `--outdir=${join(temporary, "out")}`,
      ],
      { cwd: directory, stdout: "pipe", stderr: "pipe" },
    )
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    if (exitCode !== 0) throw new Error(stdout + stderr)

    const metadata = (await Bun.file(metafile).json()) as { inputs: Record<string, unknown> }
    const inputs = Object.keys(metadata.inputs)
    const forbidden = [
      "src/app.tsx",
      "src/audio.ts",
      "src/clipboard.ts",
      "src/editor.ts",
      "src/editor-zed.ts",
      "src/persistence-native.ts",
      "src/context/theme-native.ts",
    ]

    expect(inputs.filter((input) => forbidden.includes(input))).toEqual([])
    expect(inputs.filter((input) => input.includes("/packages/core/") || input.includes("/packages/server/"))).toEqual(
      [],
    )
    expect(inputs.filter((input) => /^(?:bun:|node:(?:child_process|fs|os|stream|tty|util))/.test(input))).toEqual([])
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})
