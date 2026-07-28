import { expect, test } from "bun:test"
import { requireRuntimeLockManager } from "./runtime-lock"

test("fails closed when the Web Locks API is unavailable", () => {
  expect(() => requireRuntimeLockManager(undefined)).toThrow("requires the Web Locks API")
})
