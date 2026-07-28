import { dirname, join } from "node:path"

type CargoPackage = {
  name: string
  version: string
  license: string | null
  license_file: string | null
  manifest_path: string
  source: string | null
}

type CargoMetadata = {
  packages: CargoPackage[]
  workspace_root: string
}

const [metadataPath, rustDoc, shimRoot, output] = Bun.argv.slice(2)
if (!metadataPath || !rustDoc || !shimRoot || !output)
  throw new Error("Usage: build-ripgrep-notices.ts <metadata> <rust-doc> <shim-root> <output>")

const metadata = (await Bun.file(metadataPath).json()) as CargoMetadata
const packages = metadata.packages.toSorted((left, right) =>
  left.name === right.name ? compare(left.version, right.version) : compare(left.name, right.name),
)
const licenses = new Map<string, { content: string; names: Set<string>; files: Set<string> }>()

for (const item of packages) {
  const directory = dirname(item.manifest_path)
  const localLicenses = licenseFiles(directory)
  const paths = item.license_file
    ? [item.license_file]
    : localLicenses.length
      ? localLicenses
      : item.source === null
        ? licenseFiles(metadata.workspace_root)
        : []
  if (!paths.length) throw new Error(`No license file found for ${item.name} ${item.version}`)
  for (const path of paths) {
    const content = normalize(await Bun.file(path).text())
    const hash = new Bun.CryptoHasher("sha256").update(content).digest("hex")
    const existing = licenses.get(hash) ?? { content, names: new Set<string>(), files: new Set<string>() }
    existing.names.add(`${item.name} ${item.version}`)
    existing.files.add(path.split("/").at(-1)!)
    licenses.set(hash, existing)
  }
}

const sections = [
  "OpenCode Browser TUI - Third-Party Notices",
  "==========================================",
  "",
  "This file covers the pinned ripgrep WASI binary and its build-time dependency",
  "closure. The Cargo inventory is intentionally a superset of linked code.",
  "",
  "Pinned source: ripgrep 14.1.1",
  "Commit: 4649aa9700619f94cf9c66876e9549d83420e16c",
  "Rust toolchain: 1.85.1, target wasm32-wasip1",
  "",
  "Cargo Package Inventory",
  "-----------------------",
  "",
  ...packages.map((item) => `${item.name} ${item.version}: ${item.license ?? "license file"}`),
  "",
  "Cargo License Files",
  "-------------------",
]

for (const item of [...licenses.values()].toSorted((left, right) =>
  compare([...left.names].join(", "), [...right.names].join(", ")),
)) {
  sections.push("", `For: ${[...item.names].toSorted().join(", ")}`, `Files: ${[...item.files].toSorted().join(", ")}`, "")
  sections.push(item.content)
}

sections.push("", "Rust Standard Library", "---------------------")
for (const name of ["COPYRIGHT", "LICENSE-APACHE", "LICENSE-MIT"]) {
  sections.push("", name, "", normalize(await Bun.file(join(rustDoc, name)).text()))
}

sections.push("", "@bjorn3/browser_wasi_shim 0.4.2", "--------------------------------", "")
sections.push(normalize(await Bun.file(join(shimRoot, "LICENSE-MIT")).text()))
sections.push("", normalize(await Bun.file(new URL("./micropython/THIRD_PARTY_NOTICES.txt", import.meta.url)).text()))

await Bun.write(output, `${sections.join("\n")}\n`)
console.log(`Generated ${output} (${packages.length} Cargo packages)`)

function licenseFiles(directory: string) {
  return [...new Bun.Glob("*").scanSync({ cwd: directory, onlyFiles: true })]
    .filter((name) => /^(?:LICENSE|COPYING|UNLICENSE|NOTICE)/i.test(name))
    .toSorted()
    .map((name) => join(directory, name))
}

function normalize(value: string) {
  return value.replaceAll("\r\n", "\n").trim()
}

function compare(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0
}
