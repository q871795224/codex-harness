import { beforeEach, expect, it, vi } from 'vitest'
import { appServer } from '../runtime/appServerClient'
import { runtime } from '../runtime/bridge'
import { parseMessageLocator } from '../domain/messageLocator'
import { createManagementHandler, type ManagementContext } from './service'
import type { ClaudeSessionMessage } from '../claude/types'

vi.mock('../runtime/appServerClient', () => ({ appServer: {
  readThread: vi.fn(), listItems: vi.fn(), listThreads: vi.fn(), resumeThread: vi.fn(), startTurn: vi.fn(),
} }))
vi.mock('../runtime/bridge', () => ({ runtime: { listClaudeSessions: vi.fn(), readClaudeHistory: vi.fn(), startClaudeTurn: vi.fn() } }))
const context = { harness: { phase: 'ready', selectedThreadId: 'unrelated', threads: [] }, plugins: { loading: false } } as unknown as ManagementContext
const call = (method: string, params: Record<string, unknown>) => createManagementHandler(() => context)({ requestId: 'read', method, params })
const history = (params: Record<string, unknown> = {}) => call('sessions.history', { id: 'origin', ...params }) as Promise<{
  provider: string; session: { name: string }; data: Array<{ role: string; text: string; reference: string; textTruncated: boolean; originalTextChars: number }>;
  nextCursor: string | null; scannedItems: number;
}>
const native = (type: ClaudeSessionMessage['type'], uuid: string, content: unknown, extra: Partial<ClaudeSessionMessage> = {}): ClaudeSessionMessage =>
  ({ type, uuid, sessionId: 'sdk', message: { content }, parentToolUseId: null, timestamp: null, ...extra })

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(appServer.readThread).mockResolvedValue({ thread: { id: 'origin', name: '旧会话', cwd: '/repo' } } as never)
  vi.mocked(runtime.listClaudeSessions).mockImplementation(async archived => archived ? [
    { id: 'claude:old', title: '安全整改', cwd: '/repo', providerSessionId: 'sdk', archived: true, createdAt: 1, updatedAt: 2 },
  ] : [])
  vi.mocked(runtime.readClaudeHistory).mockResolvedValue({ messages: [
    native('user', 'u1', '问题'),
    native('assistant', 'a1', [{ type: 'text', text: '答复一' }, { type: 'thinking', thinking: 'private-reasoning' }]),
    native('assistant', 'a2', [{ type: 'text', text: '答复二' }]),
    native('user', 'tool-result', [{ type: 'tool_result', tool_use_id: 'tool', content: 'private-output' }]),
    native('assistant', 'sub', 'private-subagent', { parentToolUseId: 'parent' }),
    native('assistant', 'foreign', 'private-other-session', { sessionId: 'other' }),
    native('user', 'u2', [{ type: 'image', source: { data: 'private-base64' } }]),
  ] })
})

it('reads an unloaded Codex session, skips process items, and continues without changing the selected session', async () => {
  vi.mocked(appServer.listItems)
    .mockResolvedValueOnce({ data: [{ turnId: 't1', item: { id: 'u1', type: 'userMessage', content: [{ type: 'text', text: '问题', text_elements: [] }] } }], nextCursor: 'c1' })
    .mockResolvedValueOnce({ data: [{ turnId: 't1', item: { id: 'tool', type: 'commandExecution', aggregatedOutput: 'private-output' } }], nextCursor: 'c2' })
    .mockResolvedValueOnce({ data: [{ turnId: 't1', item: { id: 'a1', type: 'agentMessage', text: '答案' } }], nextCursor: 'c3' })
    .mockResolvedValueOnce({ data: [], nextCursor: null })
  const first = await history({ limit: 2 })
  expect(first.data.map(m => [m.role, m.text])).toEqual([['user', '问题'], ['assistant', '答案']])
  expect(first.scannedItems).toBe(3)
  expect(parseMessageLocator(first.data[1].reference)).toEqual({ threadId: 'origin', turnId: 't1', itemId: 'a1' })
  expect(JSON.stringify(first)).not.toContain('private-output')
  expect((await history({ cursor: first.nextCursor })).nextCursor).toBeNull()
  expect(appServer.listItems).toHaveBeenLastCalledWith({ threadId: 'origin', cursor: 'c3', limit: 1, sortDirection: 'asc' })
  expect(appServer.readThread).toHaveBeenCalledWith({ threadId: 'origin', includeTurns: false })
  expect(context.harness.selectedThreadId).toBe('unrelated')
  expect(appServer.resumeThread).not.toHaveBeenCalled()
  expect(appServer.startTurn).not.toHaveBeenCalled()
})

it('reads archived Claude history with stable native references and the same text shape', async () => {
  const first = await history({ id: 'claude:old', limit: 2 })
  expect(first.provider).toBe('claude')
  expect(first.session.name).toBe('安全整改')
  expect(first.data.map(m => [m.role, m.text])).toEqual([['user', '问题'], ['assistant', '答复一\n\n答复二']])
  expect(parseMessageLocator(first.data[1].reference)).toEqual({ threadId: 'claude:old', turnId: 'u1', itemId: 'a1' })
  const second = await history({ id: 'claude:old', cursor: first.nextCursor })
  expect(second.data.map(m => m.text)).toEqual(['[图片输入]'])
  expect(second.nextCursor).toBeNull()
  expect(JSON.stringify([first, second])).not.toContain('private-')
  expect(runtime.readClaudeHistory).toHaveBeenCalledWith('claude:old', '/repo', 'sdk')
  expect(runtime.startClaudeTurn).not.toHaveBeenCalled()
  expect(appServer.readThread).not.toHaveBeenCalled()
})

it('supports descending order and marks clipped text without breaking Unicode', async () => {
  vi.mocked(appServer.listItems).mockResolvedValue({ data: [{ turnId: 't', item: { id: 'a', type: 'agentMessage', text: 'A😀BC' } }], nextCursor: null })
  const result = await history({ direction: 'desc', maxMessageChars: 2 })
  expect(result.data[0]).toMatchObject({ text: 'A', textTruncated: true, originalTextChars: 5 })
  expect(appServer.listItems).toHaveBeenCalledWith(expect.objectContaining({ sortDirection: 'desc' }))
  const claude = await history({ id: 'claude:old', direction: 'desc', limit: 1 })
  expect(claude.data[0].text).toBe('[图片输入]')
  expect(claude.nextCursor).not.toBeNull()
})

it('bounds tool-only scans and rejects native cursor loops', async () => {
  let index = 0
  vi.mocked(appServer.listItems).mockImplementation(async () => ({ data: [], nextCursor: String(++index) }))
  const page = await history()
  expect(page.data).toEqual([])
  expect(page.scannedItems).toBe(50)
  expect(page.nextCursor).not.toBeNull()
  vi.mocked(appServer.listItems).mockResolvedValue({ data: [], nextCursor: 'stuck' })
  await expect(history()).rejects.toThrow('分页未前进')
})

it('rejects invalid parameters, foreign cursors and unsupported providers before reading history', async () => {
  for (const params of [{ id: '' }, { id: 'superbot:one' }, { limit: 0 }, { limit: 51 }, { limit: 1.5 },
    { direction: 'backwards' }, { maxMessageChars: 10001 }, { cursor: '%bad' }, { command: 'turn/start' }]) {
    await expect(history(params)).rejects.toThrow()
  }
  expect(appServer.readThread).not.toHaveBeenCalled()
  vi.mocked(appServer.listItems).mockResolvedValue({ data: [{ turnId: 't', item: { id: 'a', type: 'agentMessage', text: 'A' } }], nextCursor: 'more' })
  const first = await history({ limit: 1 })
  vi.clearAllMocks()
  await expect(history({ id: 'claude:old', cursor: first.nextCursor })).rejects.toThrow('cursor')
  await expect(history({ direction: 'desc', cursor: first.nextCursor })).rejects.toThrow('cursor')
  expect(appServer.readThread).not.toHaveBeenCalled()
  expect(runtime.listClaudeSessions).not.toHaveBeenCalled()
})

it('reports missing or unpersisted Claude sessions and propagates provider failures', async () => {
  await expect(history({ id: 'claude:missing' })).rejects.toThrow('不存在')
  vi.mocked(runtime.listClaudeSessions).mockResolvedValue([{ id: 'claude:draft', providerSessionId: null }] as never)
  await expect(history({ id: 'claude:draft' })).rejects.toThrow('尚未持久化')
  vi.mocked(appServer.readThread).mockRejectedValue(new Error('history unavailable'))
  await expect(history()).rejects.toThrow('history unavailable')
})

it('searches persisted Codex title metadata independently of the loaded view, with native pagination', async () => {
  vi.mocked(appServer.listThreads).mockResolvedValue({ data: [
    { id: 'unloaded', name: '安全整改', cwd: '/repo', createdAt: 1, updatedAt: 2 },
    { id: 'ephemeral', ephemeral: true }, { id: 'assistant', harnessAssistant: true },
  ], nextCursor: 'next' } as never)
  const params = { query: '安全', provider: 'codex', archived: true, cwd: '/repo', limit: 3 }
  const first = await call('sessions.search', params) as { data: Array<{ id: string }>; nextCursor: string }
  expect(first.data.map(s => s.id)).toEqual(['unloaded'])
  expect(appServer.listThreads).toHaveBeenCalledWith(expect.objectContaining({ searchTerm: '安全', archived: true, cwd: '/repo', modelProviders: [], useStateDbOnly: true }))
  vi.mocked(appServer.listThreads).mockResolvedValue({ data: [], nextCursor: null })
  await call('sessions.search', { ...params, cursor: first.nextCursor })
  expect(appServer.listThreads).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'next' }))
  await expect(call('sessions.search', { ...params, query: 'other', cursor: first.nextCursor })).rejects.toThrow('cursor')
  expect(context.harness.threads).toEqual([])
})

it('searches and pages Claude titles with archive and exact workspace filters, without reading message bodies', async () => {
  vi.mocked(runtime.listClaudeSessions).mockResolvedValue([
    { id: 'claude:2', title: '安全 B', cwd: '/repo', updatedAt: 2 },
    { id: 'claude:1', title: '安全 A', cwd: '/repo', updatedAt: 3 },
    { id: 'claude:wrong', title: '安全 C', cwd: '/other', updatedAt: 4 },
  ] as never)
  const params = { query: '安全', provider: 'claude', archived: true, cwd: '/repo', limit: 1 }
  const first = await call('sessions.search', params) as { data: Array<{ id: string }>; nextCursor: string }
  expect(first.data.map(s => s.id)).toEqual(['claude:1'])
  const second = await call('sessions.search', { ...params, cursor: first.nextCursor }) as typeof first
  expect(second.data.map(s => s.id)).toEqual(['claude:2'])
  expect(second.nextCursor).toBeNull()
  expect(runtime.listClaudeSessions).toHaveBeenCalledWith(true)
  expect(runtime.readClaudeHistory).not.toHaveBeenCalled()
  expect(appServer.listThreads).not.toHaveBeenCalled()
})
