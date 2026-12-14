import { beforeEach, expect, it, vi } from 'vitest'
import { messageLocator, parseMessageLocator } from '../domain/messageLocator'
import { createManagementHandler, type ManagementContext } from './service'
import { appServer } from '../runtime/appServerClient'
import { runtime } from '../runtime/bridge'

vi.mock('../runtime/appServerClient', () => ({ appServer: { readThread: vi.fn(), listItems: vi.fn() } }))
vi.mock('../runtime/bridge', () => ({ runtime: { readSuperbotReference: vi.fn(), listClaudeSessions: vi.fn(), readClaudeHistory: vi.fn() } }))
const reference = 'harness-message://codex/origin/turn/message'
const context = { harness: { phase: 'ready', selectedThreadId: 'unrelated' }, plugins: { loading: false } } as ManagementContext
const handler = createManagementHandler(() => context)
const call = (params: Record<string, unknown>) => handler({ requestId: 'read', method: 'messages.get', params })
const relayRead = (params: Record<string, unknown>) => handler({ requestId: 'relay-read', method: 'relay.readReference', params })

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(appServer.readThread).mockResolvedValue({ thread: { id: 'origin', name: '诊断会话', cwd: '/repo' } } as never)
})

it('locates an unloaded message through every page without selecting or resuming the session', async () => {
  vi.mocked(appServer.listItems)
    .mockResolvedValueOnce({ data: [{ turnId: 'turn', item: { id: 'other', type: 'agentMessage', text: '别的消息' } }], nextCursor: 'next' })
    .mockResolvedValueOnce({ data: [{ turnId: 'turn', item: { id: 'message', type: 'userMessage', content: [{ type: 'text', text: '精确消息', text_elements: [] }] } }], nextCursor: null })
  expect(await call({ reference })).toMatchObject({ threadId: 'origin', turnId: 'turn', itemId: 'message',
    session: { id: 'origin', name: '诊断会话', cwd: '/repo' }, item: { type: 'userMessage', content: [{ text: '精确消息' }] } })
  expect(appServer.readThread).toHaveBeenCalledWith({ threadId: 'origin', includeTurns: false })
  expect(appServer.listItems).toHaveBeenLastCalledWith({ threadId: 'origin', turnId: 'turn', cursor: 'next', limit: 1, sortDirection: 'asc' })
  expect(context.harness.selectedThreadId).toBe('unrelated')
})

it('rejects missing items and cursor loops instead of returning a nearby message', async () => {
  vi.mocked(appServer.listItems).mockResolvedValue({ data: [], nextCursor: null })
  await expect(call({ reference })).rejects.toThrow('消息不存在')
  vi.mocked(appServer.listItems).mockResolvedValue({ data: [], nextCursor: 'stuck' })
  await expect(call({ reference })).rejects.toThrow('分页未前进')
})

it('requires the exact turn and rejects malformed references before reading history', async () => {
  vi.mocked(appServer.listItems).mockResolvedValue({ data: [{ turnId: 'wrong', item: { id: 'message', type: 'userMessage' } }], nextCursor: null })
  await expect(call({ reference })).rejects.toThrow('消息不存在')
  vi.clearAllMocks()
  for (const reference of ['message', 'https://codex/origin/turn/message', 'harness-message://codex/origin/turn/', 'harness-message://codex/origin/turn/message?extra=1']) {
    await expect(call({ reference })).rejects.toThrow()
  }
  await expect(call({ reference, command: 'turn/start' })).rejects.toThrow()
  expect(appServer.readThread).not.toHaveBeenCalled()
})

it('roundtrips provider item IDs and omits references without stable identities', () => {
  const entry = { turnId: 'turn:1', item: { id: 'msg/中文%?#', type: 'agentMessage' } }
  expect(parseMessageLocator(messageLocator('origin', entry)!)).toEqual({ threadId: 'origin', turnId: 'turn:1', itemId: 'msg/中文%?#' })
  expect(messageLocator('origin', { ...entry, item: { type: 'userMessage' } })).toBeUndefined()
  expect(messageLocator(null, entry)).toBeUndefined()
  expect(messageLocator('claude:session', entry)).toBeUndefined()
})

it('uses Claude native UUIDs rather than render IDs, including after a reload', async () => {
  const entry = { turnId: 'local-turn', item: { id: 'local-assistant', type: 'agentMessage', providerTurnId: 'native-user', providerMessageId: 'native-answer' } }
  const reference = messageLocator('claude:origin', entry)!
  expect(reference).toBe('harness-message://claude/claude%3Aorigin/native-user/native-answer')
  expect(messageLocator('claude:origin', { ...entry, turnId: 'reloaded-turn', item: { ...entry.item, id: 'reloaded-item' } })).toBe(reference)
  vi.mocked(runtime.listClaudeSessions).mockImplementation(async archived => archived ? [{ id: 'claude:origin', providerSessionId: 'sdk-session', title: '归档会话', cwd: '/repo' }] as never : [])
  vi.mocked(runtime.readClaudeHistory).mockResolvedValue({ messages: [
    { type: 'user', uuid: 'native-user', sessionId: 'sdk-session', message: { content: '问题' }, parentToolUseId: null, timestamp: null },
    { type: 'assistant', uuid: 'native-answer', sessionId: 'sdk-session', message: { content: [{ type: 'text', text: '答案' }] }, parentToolUseId: null, timestamp: null },
  ] })
  expect(await call({ reference })).toMatchObject({ provider: 'claude', turnId: 'native-user', itemId: 'native-answer', session: { name: '归档会话' }, item: { text: '答案' }, nativeMessage: { uuid: 'native-answer' } })
  expect(runtime.readClaudeHistory).toHaveBeenCalledWith('claude:origin', '/repo', 'sdk-session')
  const relay = await relayRead({ reference, history: true })
  expect(relay).toMatchObject({
    provider: 'claude', session: { name: '归档会话' }, message: { reference, text: '答案' },
    history: { data: [{ text: '答案' }, { text: '问题' }], nextCursor: null },
  })
  expect(relay).not.toHaveProperty('nativeMessage')
  await expect(call({ reference: reference.replace('native-user', 'wrong-turn') })).rejects.toThrow('消息不存在')
  await expect(call({ reference: reference.replace('native-answer', 'missing') })).rejects.toThrow('消息不存在')
  expect(appServer.readThread).not.toHaveBeenCalled()
})

it('rejects provider mismatches before reading either provider', async () => {
  for (const reference of ['harness-message://claude/origin/turn/item', 'harness-message://codex/claude%3Aorigin/turn/item', 'harness-message://superbot/origin/turn/item']) {
    await expect(call({ reference })).rejects.toThrow()
  }
  expect(runtime.listClaudeSessions).not.toHaveBeenCalled()
  expect(appServer.readThread).not.toHaveBeenCalled()
})

it('reads a Codex reference from a Claude relay and pages the referenced session, without returning raw items', async () => {
  const message = { turnId: 'turn', item: { type: 'userMessage', id: 'message', content: [
    { type: 'text', text: '原始需求' },
    { type: 'image', url: 'data:image/png;base64,fixture' },
  ] } }
  const reply = { turnId: 'later', item: { type: 'agentMessage', id: 'reply', text: '最新进展' } }
  let index = 0
  vi.mocked(appServer.listItems).mockImplementation(async params => {
    if (params.turnId) return { data: [message], nextCursor: null } as never
    if (params.cursor === 'older') return { data: [message], nextCursor: null } as never
    const nextCursor = ++index === 8 ? 'older' : 'page-' + index
    return { data: [reply], nextCursor } as never
  })

  const first = await relayRead({ reference, history: true }) as { history: { nextCursor: string } }
  expect(first).toMatchObject({
    provider: 'codex', session: { id: 'origin', cwd: '/repo' },
    message: { reference, role: 'user', text: '原始需求\n[图片输入]' },
    history: { data: Array(8).fill(expect.objectContaining({ text: '最新进展' })), nextCursor: expect.any(String) },
  })
  expect(JSON.stringify(first)).not.toContain('base64')
  expect(await relayRead({ reference, cursor: first.history.nextCursor })).toMatchObject({
    history: { data: [{ text: '原始需求\n[图片输入]' }], nextCursor: null },
  })
  expect(appServer.listItems).toHaveBeenLastCalledWith({ threadId: 'origin', sortDirection: 'desc', cursor: 'older', limit: 1 })
})

it('verifies the exact reference before a relay can read its session history', async () => {
  vi.mocked(appServer.listItems).mockResolvedValue({ data: [], nextCursor: null })
  await expect(relayRead({ reference, history: true })).rejects.toThrow('消息不存在')
  expect(appServer.listItems).toHaveBeenCalledExactlyOnceWith({
    threadId: 'origin', turnId: 'turn', cursor: null, limit: 1, sortDirection: 'asc',
  })
})

it.each(['user', 'assistant'] as const)('reads copied SuperBot %s text offline even from a relay', async role => {
  const reference = 'harness-message://superbot/superbot%3Aone/task/item'
  vi.mocked(runtime.readSuperbotReference).mockResolvedValue({ name: '云端', role, text: '原文' })
  const item = role === 'user' ? { type: 'userMessage', content: [{ text: '原文' }] } : { type: 'agentMessage', text: '原文' }
  expect(await call({ reference })).toMatchObject({ reference, provider: 'superbot', session: { name: '云端', cwd: null }, item })
  expect(runtime.readSuperbotReference).toHaveBeenCalledWith({ threadId: 'superbot:one', turnId: 'task', itemId: 'item' })
  expect(await relayRead({ reference, history: true })).toMatchObject({
    message: { reference, role, text: '原文' }, history: { data: [], nextCursor: null, coverage: expect.stringContaining('单条消息') },
  })
  vi.mocked(runtime.readSuperbotReference).mockRejectedValueOnce(new Error('本机未找到'))
  await expect(call({ reference })).rejects.toThrow('本机未找到')
  await expect(call({ reference: reference.replace('//superbot/', '//codex/') })).rejects.toThrow('Provider')
  expect(appServer.readThread).not.toHaveBeenCalled()
})
