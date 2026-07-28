import { pythonLimits } from "./python-protocol"
import { isWorkspacePathUnicode } from "./workspace"

type PythonSnapshotFile = {
  path: string
  data: Uint8Array
}

export function selectPythonSnapshot<T extends PythonSnapshotFile>(files: readonly T[], priority?: T) {
  const selected = priority ? [priority] : []
  const selectedPaths = new Set(selected.map((file) => file.path))
  const initial = priority ? snapshotCost(priority) : emptyCost
  if (!initial) throw new Error("Python entry path cannot be represented in the browser runtime")
  let fileBytes = initial.fileBytes
  let pathBytes = initial.pathBytes
  let pathComponents = initial.pathComponents
  let directoryPathBytes = initial.directoryPathBytes
  files
    .filter((file) => file.path !== priority?.path)
    .toSorted((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
    .forEach((file) => {
      const cost = snapshotCost(file)
      if (
        !cost ||
        selected.length >= pythonLimits.maxFiles ||
        cost.pathBytes > pythonLimits.filePathBytes ||
        cost.fileBytes > pythonLimits.fileBytes ||
        fileBytes + cost.fileBytes > pythonLimits.aggregateFileBytes ||
        pathBytes + cost.pathBytes > pythonLimits.aggregatePathBytes ||
        pathComponents + cost.pathComponents > pythonLimits.aggregatePathComponents ||
        directoryPathBytes + cost.directoryPathBytes > pythonLimits.aggregateDirectoryPathBytes ||
        priority?.path.startsWith(`${file.path}/`) ||
        hasSelectedAncestor(file.path, selectedPaths)
      )
        return
      selected.push(file)
      selectedPaths.add(file.path)
      fileBytes += cost.fileBytes
      pathBytes += cost.pathBytes
      pathComponents += cost.pathComponents
      directoryPathBytes += cost.directoryPathBytes
    })
  const omitted = files.length - selected.length
  return {
    files: selected,
    omitted,
    warning: omitted
      ? `Python snapshot omitted ${omitted} unsupported, conflicting, or over-limit workspace file${omitted === 1 ? "" : "s"}.`
      : "",
  }
}

const emptyCost = { fileBytes: 0, pathBytes: 0, pathComponents: 0, directoryPathBytes: 0 }

function hasSelectedAncestor(path: string, selected: ReadonlySet<string>) {
  const parts = path.split("/")
  let prefix = parts[0]!
  for (let index = 1; index < parts.length; index++) {
    if (selected.has(prefix)) return true
    prefix += `/${parts[index]}`
  }
  return false
}

function snapshotCost(file: PythonSnapshotFile) {
  if (!isWorkspacePathUnicode(file.path)) return
  const encoded = new TextEncoder().encode(file.path)
  let pathComponents = 1
  const directoryPathBytes = encoded.reduce((total, byte, index) => {
    if (byte !== 0x2f) return total
    pathComponents += 1
    return total + index + 11
  }, 0)
  return {
    fileBytes: file.data.byteLength,
    pathBytes: encoded.byteLength,
    pathComponents,
    directoryPathBytes,
  }
}
