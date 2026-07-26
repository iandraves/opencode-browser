import { createSimpleContext } from "./helper"

export type TuiPersistence = Readonly<{
  readText(filePath: string): Promise<string>
  readJson<T>(filePath: string): Promise<T>
  writeText(filePath: string, content: string): Promise<void>
  appendText(filePath: string, content: string): Promise<void>
  writeJson(filePath: string, value: unknown): Promise<void>
  withLock<T>(key: string, task: () => Promise<T>): Promise<T>
}>

export const { use: useTuiPersistence, provider: TuiPersistenceProvider } = createSimpleContext({
  name: "TuiPersistence",
  init: (props: { value: TuiPersistence }) => props.value,
})
