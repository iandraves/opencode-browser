export function formatBrowserHostDateTime(
  date = new Date(),
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "unknown",
) {
  if (!Number.isFinite(date.getTime())) throw new Error("Browser host date/time is invalid")
  const offsetMinutes = -date.getTimezoneOffset()
  const offsetSign = offsetMinutes >= 0 ? "+" : "-"
  const offset = `${offsetSign}${pad(Math.floor(Math.abs(offsetMinutes) / 60))}:${pad(Math.abs(offsetMinutes) % 60)}`
  const local = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, "0")}${offset}`
  return [
    "Current date and time from the user's browser host at the start of this request:",
    `Local: ${local}`,
    `IANA time zone: ${timeZone}`,
    `UTC offset: ${offset}`,
    `UTC instant: ${date.toISOString()}`,
  ].join("\n")
}

function pad(value: number) {
  return String(value).padStart(2, "0")
}
