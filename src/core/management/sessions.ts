import { hydrateClaudeHistory } from '../claude/history'
import type { ThreadItemEntry } from '../domain/codex'
import { messageLocator } from '../domain/messageLocator'
import { appServer } from '../runtime/appServerClient'
import { runtime } from '../runtime/bridge'
import { boolean, choice, keys, number, string } from './validation'

// Bind continuation tokens to the query, so a pasted cursor cannot read a different session.
function position(value: unknown, scope: string): string | null {
  if (value === undefined) return null
  try {
    const cursor = JSON.parse(decodeURIComponent(string(value, 'cursor', 20_000)))
    if (cursor.version === 1 && cursor.scope === scope && typeof cursor.position === 'string' && cursor.position) return cursor.position
  } catch { /* Report malformed and mismatched cursors consistently. */ }
  throw new Error('cursor 无效或不属于本次查询，请保留原查询参数翻页')
}

function continuation(scope: string, next: string | null): string | null {
  return next === null ? null : encodeURIComponent(JSON.stringify({ version: 1, scope, position: next }))
}

function offset(value: string | null): number {
  if (value === null) return 0
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('cursor 分页位置无效')
  return Number(value)
}

export async function searchSessions(p: Record<string, unknown>) {
  keys(p, ['query', 'provider', 'archived', 'cwd', 'cursor', 'limit'])
  const query = p.query === undefined ? '' : string(p.query, 'query', 1000, true)
  const provider = choice(p.provider ?? 'codex', ['codex', 'claude'] as const, 'provider')
  const archived = p.archived === undefined ? false : boolean(p.archived, 'archived')
  const cwd = p.cwd === undefined ? null : string(p.cwd, 'cwd', 4096)
  const limit = number(p.limit ?? 20, 1, 100, 'limit')
  const scope = JSON.stringify(['sessions.search', provider, query, archived, cwd])
  const cursor = position(p.cursor, scope)
  if (provider === 'claude') {
    const sessions = (await runtime.listClaudeSessions(archived))
      .filter(s => (!cwd || s.cwd === cwd) && s.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    const start = offset(cursor)
    return { provider, source: 'Harness Claude session catalog', coverage: 'title metadata only; includes unloaded Harness sessions',
      data: sessions.slice(start, start + limit).map(s => ({ id: s.id, name: s.title, cwd: s.cwd, archived: s.archived,
        createdAt: s.createdAt, updatedAt: s.updatedAt })),
      nextCursor: continuation(scope, start + limit < sessions.length ? String(start + limit) : null) }
  }
  const page = await appServer.listThreads({ cursor, limit, searchTerm: query, archived,
    ...(cwd ? { cwd } : {}), modelProviders: [], useStateDbOnly: true, sortKey: 'updated_at', sortDirection: 'desc' })
  if (page.nextCursor && page.nextCursor === cursor) throw new Error('会话目录分页未前进，请重试')
  return { provider, source: 'Codex App Server thread/list', coverage: 'indexed title metadata only; includes unloaded sessions',
    data: page.data.filter(s => !s.ephemeral && !s.harnessAssistant).map(s => ({ id: s.id, name: s.name, cwd: s.cwd,
      archived, createdAt: s.createdAt, updatedAt: s.updatedAt })), nextCursor: continuation(scope, page.nextCursor) }
}

export function conversationMessage(id: string, entry: ThreadItemEntry, maxChars: number) {
  const { item } = entry
  if (item.type !== 'userMessage' && item.type !== 'agentMessage') return null
  const text = item.type === 'agentMessage' ? item.text ?? '' : (item.content ?? []).map(input => {
    if (input.type === 'text') return input.text
    if (input.type === 'skill' || input.type === 'claudeSkill') return `[Skill: ${input.name}]`
    if (input.type === 'mention') return `[文件: ${input.path}]`
    return '[图片输入]'
  }).join('\n')
  const reference = messageLocator(id, entry) ?? null
  // Do not split a UTF-16 surrogate pair at the clipping boundary.
  let end = Math.min(text.length, maxChars)
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--
  return { turnId: item.providerTurnId ?? entry.turnId, itemId: item.providerMessageId ?? item.id ?? null,
    role: item.type === 'userMessage' ? 'user' : 'assistant', phase: item.phase ?? null,
    text: text.slice(0, end), textTruncated: end < text.length, originalTextChars: text.length, reference }
}

/** Only reads persisted history; never selects, resumes, subscribes or starts a model turn. */
export async function readSessionHistory(p: Record<string, unknown>) {
  keys(p, ['id', 'cursor', 'limit', 'direction', 'maxMessageChars'])
  const id = string(p.id, 'id', 512)
  if (id.startsWith('superbot:')) throw new Error('会话历史读取仅支持 Codex 和 Claude')
  const direction = choice(p.direction ?? 'asc', ['asc', 'desc'] as const, 'direction')
  const limit = number(p.limit ?? 20, 1, 50, 'limit')
  const maxChars = number(p.maxMessageChars ?? 5000, 2, 10_000, 'maxMessageChars')
  const scope = JSON.stringify(['sessions.history', id, direction])
  let cursor = position(p.cursor, scope)
  const coverage = 'persisted user and assistant text; excludes reasoning, tool calls/results and image payloads'
  if (id.startsWith('claude:')) {
    const session = (await runtime.listClaudeSessions(false)).find(s => s.id === id)
      ?? (await runtime.listClaudeSessions(true)).find(s => s.id === id)
    if (!session) throw new Error('Claude 会话不存在')
    if (!session.providerSessionId) throw new Error('Claude 会话尚未持久化')
    const history = await runtime.readClaudeHistory(session.id, session.cwd, session.providerSessionId)
    const entries = hydrateClaudeHistory(history.messages.filter(m => m.sessionId === session.providerSessionId && !m.parentToolUseId)).items
    const messages = entries.map(entry => conversationMessage(id, entry, maxChars)).filter(m => m !== null)
    if (direction === 'desc') messages.reverse()
    const start = offset(cursor)
    return { provider: 'claude', session: { id, name: session.title, cwd: session.cwd }, coverage,
      source: 'Claude SDK session history; assistant fragments merged per turn', data: messages.slice(start, start + limit),
      nextCursor: continuation(scope, start + limit < messages.length ? String(start + limit) : null) }
  }
  const { thread } = await appServer.readThread({ threadId: id, includeTurns: false })
  if (thread.id !== id) throw new Error('请求与返回会话不匹配')
  const data = []
  const seen = new Set<string>(cursor ? [cursor] : [])
  let scannedItems = 0
  do {
    // Full tool/image items can be very large; keep native pages to one item, as in precise message lookup.
    const page = await appServer.listItems({ threadId: id, cursor, limit: 1, sortDirection: direction })
    for (const entry of page.data) {
      const message = conversationMessage(id, entry, maxChars)
      if (message) data.push(message)
    }
    scannedItems++
    cursor = page.nextCursor
    if (cursor && seen.has(cursor)) throw new Error('会话历史分页未前进，请重试')
    if (cursor) seen.add(cursor)
  } while (cursor && data.length < limit && scannedItems < 50)
  return { provider: 'codex', session: { id, name: thread.name, cwd: thread.cwd }, coverage,
    source: 'Codex App Server thread/items/list', data, scannedItems, nextCursor: continuation(scope, cursor) }
}
