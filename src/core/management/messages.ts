import { textInput, type ThreadItem } from '../domain/codex'
import { parseMessageLocator } from '../domain/messageLocator'
import { appServer } from '../runtime/appServerClient'
import { runtime } from '../runtime/bridge'
import { hydrateClaudeHistory } from '../claude/history'
import { conversationMessage, readSessionHistory } from './sessions'
import { boolean, keys, string } from './validation'

/** Read the precise persisted item, including unloaded history, without resuming a thread. */
export async function readMessage(reference: string) {
  const locator = parseMessageLocator(reference)
  if (locator.threadId.startsWith('superbot:')) {
    const saved = await runtime.readSuperbotReference(locator)
    const identity = { id: locator.itemId, providerMessageId: locator.itemId, providerTurnId: locator.turnId }
    const item: ThreadItem = saved.role === 'user'
      ? { ...identity, type: 'userMessage', content: [textInput(saved.text)] }
      : { ...identity, type: 'agentMessage', text: saved.text, phase: 'final_answer' }
    return { reference, ...locator, provider: 'superbot', session: { id: locator.threadId, name: saved.name, cwd: null }, item }
  }
  if (locator.threadId.startsWith('claude:')) {
    const sessions = await runtime.listClaudeSessions(false)
    const session = sessions.find(s => s.id === locator.threadId)
      ?? (await runtime.listClaudeSessions(true)).find(s => s.id === locator.threadId)
    if (!session?.providerSessionId) throw new Error('Claude 会话不存在，或尚未持久化')
    const history = await runtime.readClaudeHistory(session.id, session.cwd, session.providerSessionId)
    // Native UUIDs survive reloads; local render turn/item IDs do not.
    const messages = history.messages.filter(message => message.sessionId === session.providerSessionId && !message.parentToolUseId)
    const entry = hydrateClaudeHistory(messages).items.find(({ item }) =>
      item.providerTurnId === locator.turnId && item.providerMessageId === locator.itemId)
    const nativeMessage = messages.find(message => message.uuid === locator.itemId)
    if (!entry || !nativeMessage) throw new Error('消息不存在，或尚未持久化；请核对消息引用')
    return { reference, ...locator, provider: 'claude',
      session: { id: session.id, name: session.title, cwd: session.cwd }, item: entry.item, nativeMessage }
  }
  const { thread } = await appServer.readThread({ threadId: locator.threadId, includeTurns: false })
  if (thread.id !== locator.threadId) throw new Error('消息引用与返回会话不匹配')
  const seen = new Set<string>()
  let cursor: string | null = null
  do {
    const page = await appServer.listItems({ threadId: locator.threadId, turnId: locator.turnId, cursor, limit: 1, sortDirection: 'asc' })
    const entry = page.data.find(e => e.turnId === locator.turnId && e.item.id === locator.itemId)
    if (entry) return {
      reference, ...locator, provider: 'codex',
      session: { id: thread.id, name: thread.name, cwd: thread.cwd },
      item: entry.item,
    }
    cursor = page.nextCursor
    if (cursor && seen.has(cursor)) throw new Error('消息历史分页未前进，请重试')
    if (cursor) seen.add(cursor)
  } while (cursor)
  throw new Error('消息不存在，或尚未持久化；请核对消息引用')
}

/** Return only conversation text to the relay model. Resolve the exact reference
 * before using its session ID for any further history reads. */
export async function readRelayReference(params: Record<string, unknown>) {
  keys(params, ['reference', 'history', 'cursor'])
  const reference = string(params.reference, 'reference', 20_000)
  const includeHistory = params.history === undefined ? false : boolean(params.history, 'history')
  const cursor = params.cursor === undefined ? undefined : string(params.cursor, 'cursor', 20_000)
  const { provider, session, threadId, turnId, item } = await readMessage(reference)
  const message = conversationMessage(threadId, { turnId, item }, 6000)
  if (!message) throw new Error('引用未指向用户或助理消息')
  if (provider === 'superbot' && (includeHistory || cursor)) {
    return { provider, session, message, history: { coverage: '仅保存了复制引用时的单条消息，无完整会话历史', data: [], nextCursor: null } }
  }
  const history = includeHistory || cursor ? await readSessionHistory({
    id: threadId, direction: 'desc', limit: 8, maxMessageChars: 3000,
    ...(cursor === undefined ? {} : { cursor }),
  }) : undefined
  return { provider, session, message, ...(history ? { history } : {}) }
}
