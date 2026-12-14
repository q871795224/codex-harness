import type { ThreadItemEntry } from './codex'

export interface MessageLocator {
  threadId: string
  turnId: string
  itemId: string
}

function providerFor(threadId: string) {
  if (threadId.startsWith('superbot:')) return 'superbot'
  if (threadId.startsWith('claude:')) return 'claude'
  return 'codex'
}

/** Provider IDs are scoped; copy all three IDs so no history scan or UI selection is needed. */
export function messageLocator(threadId: string | null | undefined, entry: ThreadItemEntry): string | undefined {
  if (!threadId) return undefined
  const provider = providerFor(threadId)
  if (provider !== 'codex') {
    const { providerTurnId, providerMessageId, type, phase } = entry.item
    if (provider === 'superbot' && type !== 'userMessage' && !(type === 'agentMessage' && phase === 'final_answer')) return undefined
    if (typeof providerTurnId !== 'string' || !providerTurnId || typeof providerMessageId !== 'string' || !providerMessageId) return undefined
    return `harness-message://${provider}/${[threadId, providerTurnId, providerMessageId].map(encodeURIComponent).join('/')}`
  }
  if (!entry.turnId || !entry.item.id) return undefined
  return `harness-message://codex/${[threadId, entry.turnId, entry.item.id].map(encodeURIComponent).join('/')}`
}

export function parseMessageLocator(reference: string): MessageLocator {
  const url = new URL(reference)
  const parts = url.pathname.slice(1).split('/').map(decodeURIComponent)
  if (url.protocol !== 'harness-message:' || !['codex', 'claude', 'superbot'].includes(url.host) || url.username || url.password || url.port
    || url.search || url.hash || parts.length !== 3 || parts.some(p => !p.trim() || p.length > 512)) {
    throw new Error('无效的 Harness 消息引用')
  }
  const [threadId, turnId, itemId] = parts
  if (url.host !== providerFor(threadId)) throw new Error('消息引用与 Provider 不匹配')
  return { threadId, turnId, itemId }
}
