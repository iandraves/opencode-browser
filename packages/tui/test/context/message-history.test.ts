import { expect, test } from "bun:test"
import { limitMessageHistory } from "../../src/context/message-history"

test("retains complete browser history without changing the default bounded window", () => {
  const messages = Array.from({ length: 150 }, (_, index) => `message-${index}`)

  expect(limitMessageHistory(messages, true)).toEqual({ removed: [], visible: messages })
  expect(limitMessageHistory(messages, false)).toEqual({
    removed: messages.slice(0, 50),
    visible: messages.slice(50),
  })
})
