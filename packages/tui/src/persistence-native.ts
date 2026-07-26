import { Flock } from "@opencode-ai/core/util/flock"
import { appendText, readJson, readText, writeJsonAtomic, writeText } from "./util/persistence"
import type { TuiPersistence } from "./context/persistence"

export const persistence: TuiPersistence = {
  readText,
  readJson,
  writeText,
  appendText,
  writeJson: writeJsonAtomic,
  withLock(key, task) {
    return Flock.withLock(key, task)
  },
}
