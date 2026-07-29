export function selectProviderHistory<T extends { info: { id: string } }>(
  messages: readonly T[],
  currentUserID: string,
) {
  const boundedStart = Math.max(0, messages.length - 100)
  const currentStart = messages.findIndex((message) => message.info.id === currentUserID)
  return messages.slice(currentStart === -1 ? boundedStart : Math.min(currentStart, boundedStart))
}
