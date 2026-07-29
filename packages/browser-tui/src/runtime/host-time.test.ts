import { describe, expect, test } from "bun:test"
import { formatBrowserHostDateTime } from "./host-time"

describe("browser host date/time", () => {
  test("includes exact local, zone, offset, and UTC values", () => {
    class HostDate extends Date {
      override getFullYear() {
        return 2026
      }
      override getMonth() {
        return 6
      }
      override getDate() {
        return 28
      }
      override getHours() {
        return 21
      }
      override getMinutes() {
        return 7
      }
      override getSeconds() {
        return 9
      }
      override getMilliseconds() {
        return 42
      }
      override getTimezoneOffset() {
        return -345
      }
    }

    expect(formatBrowserHostDateTime(new HostDate("2026-07-28T15:22:09.042Z"), "Asia/Kathmandu")).toBe(
      [
        "Current date and time from the user's browser host at the start of this request:",
        "Local: 2026-07-28T21:07:09.042+05:45",
        "IANA time zone: Asia/Kathmandu",
        "UTC offset: +05:45",
        "UTC instant: 2026-07-28T15:22:09.042Z",
      ].join("\n"),
    )
  })
})
