import type { ThreadItem } from './codex'

export function isRelayDispatchTool(name: unknown) {
  return typeof name === 'string' && /^(?:mcp__harness__)?harness_session_(?:spawn|send)$/.test(name)
}

/** Both providers return the native tool receipt in a text content block. */
export function relayDispatchReceipt(item: ThreadItem) {
  if (item.type !== 'dynamicToolCall' || !isRelayDispatchTool(item.tool) || item.status === 'failed'
    || item.success === false || !Array.isArray(item.contentItems)) return null
  for (const block of item.contentItems) {
    if (typeof block?.text !== 'string') continue
    try {
      const receipt = JSON.parse(block.text)
      if (receipt?.status === 'running' && typeof receipt.threadId === 'string' && receipt.threadId
        && typeof receipt.title === 'string' && receipt.title && typeof receipt.turnId === 'string' && receipt.turnId) {
        return { threadId: receipt.threadId as string, turnId: receipt.turnId as string, title: receipt.title as string,
          warning: typeof receipt.callbackWarning === 'string' ? receipt.callbackWarning : null }
      }
    } catch { /* Tool errors can be plain text. */ }
  }
  return null
}

export function isPureRelayDispatch(calls: ThreadItem[], finalText: string) {
  return finalText.trim() === '已派发。' && calls.length > 0 && calls.every(item => {
    const receipt = relayDispatchReceipt(item)
    return receipt !== null && !receipt.warning
  })
}
