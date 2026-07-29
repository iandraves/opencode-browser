import { expect, test } from "bun:test"
import { selectProviderHistory } from "./provider-history"

test("keeps the complete active tool chain beyond the historical context window", () => {
  const messages = Array.from({ length: 150 }, (_, index) => ({ info: { id: `message-${index}` } }))

  expect(selectProviderHistory(messages, "message-20")).toEqual(messages.slice(20))
  expect(selectProviderHistory(messages, "message-80")).toEqual(messages.slice(50))
  expect(selectProviderHistory(messages, "missing")).toEqual(messages.slice(50))
})
