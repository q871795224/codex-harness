// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtime } from '../../core/runtime/bridge'
import type { ClaudeProviderSnapshot, ClaudeSessionRecord } from '../../core/claude/types'
import { useClaudeHarness } from './useClaudeHarness'

vi.mock('../../core/runtime/bridge', () => ({ runtime: {
  getAppState: vi.fn().mockResolvedValue(null),
  listenClaudeEvents: vi.fn().mockResolvedValue(() => {}),
  listenClaudeTransport: vi.fn().mockResolvedValue(() => {}),
  claudeRuntimeStatus: vi.fn().mockResolvedValue({ available: true }),
  claudeRequest: vi.fn(),
  listClaudeModels: vi.fn().mockResolvedValue({ models: [] }),
  listClaudeSessions: vi.fn(),
  stopClaudeSession: vi.fn().mockResolvedValue(undefined),
  setAppState: vi.fn().mockResolvedValue(undefined),
  answerClaudeApproval: vi.fn().mockResolvedValue({ resolvedSeq: 20 }),
} }))

const session: ClaudeSessionRecord = {
  id: 'claude:fixture', providerSessionId: null, archived: false,
  title: 'fixture', cwd: '/fixture', createdAt: 1, updatedAt: 1,
}
const snapshot = (backgroundTaskCount = 0): ClaudeProviderSnapshot => ({
  daemonPid: 1, daemonInstanceId: 'daemon', latestEventSeq: 10, snapshotSeq: 10,
  activeTurns: [], pendingApprovals: [],
  sessionActivities: [{ sessionId: session.id, state: 'idle', backgroundTaskCount }],
})
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(runtime.listClaudeSessions).mockResolvedValue([session])
  vi.mocked(runtime.claudeRequest).mockResolvedValue(snapshot(1))
})
afterEach(cleanup)

it('keeps the latest Claude turn timestamp when a list refresh returns an older index', async () => {
  const { result } = renderHook(() => useClaudeHarness())
  await waitFor(() => expect(result.current.loaded).toBe(true))
  const event = vi.mocked(runtime.listenClaudeEvents).mock.calls.at(-1)![0]
  act(() => event({ method: 'turn/started', seq: 11, params: { sessionId: session.id, turnId: 'turn', updatedAt: 2_000 } }))
  expect(result.current.threads[0].recencyAt).toBe(2)
  act(() => event({ method: 'turn/completed', seq: 12, params: { sessionId: session.id, turnId: 'turn', updatedAt: 3_000 } }))
  await act(async () => { await result.current.refresh() })
  expect(result.current.threads[0].recencyAt).toBe(3)
})

it('restores background-only activity on mount without reopening a completed turn', async () => {
  const { result } = renderHook(() => useClaudeHarness())
  await waitFor(() => expect(result.current.loaded).toBe(true))
  expect(result.current.activeTurnIds).toEqual({})
  expect(result.current.threads[0].status.type).toBe('active')
  await act(async () => { await result.current.stopTurn(session.id) })
  expect(runtime.stopClaudeSession).toHaveBeenCalledExactlyOnceWith(session.id)
  expect(result.current.threads[0].status.type).toBe('active')
  const event = vi.mocked(runtime.listenClaudeEvents).mock.calls.at(-1)![0]
  act(() => event({ method: 'session/activity', seq: 11, params: { sessionId: session.id, state: 'idle', backgroundTaskCount: 0 } }))
  expect(result.current.threads[0].status.type).toBe('idle')
})

it.each([0, 2])('preserves a live activity update newer than the in-flight snapshot (tasks=%s)', async count => {
  let resolve!: (value: ClaudeProviderSnapshot) => void
  vi.mocked(runtime.claudeRequest).mockReturnValueOnce(new Promise(done => { resolve = done }))
  const { result } = renderHook(() => useClaudeHarness())
  await waitFor(() => expect(runtime.claudeRequest).toHaveBeenCalled())
  const event = vi.mocked(runtime.listenClaudeEvents).mock.calls.at(-1)![0]
  act(() => event({ method: 'session/activity', seq: 12, params: { sessionId: session.id, state: 'idle', backgroundTaskCount: count } }))
  await act(async () => { resolve(snapshot(1)) })
  expect(result.current.sessionActivities[session.id].backgroundTaskCount).toBe(count)
  expect(result.current.threads[0].status.type).toBe(count ? 'active' : 'idle')
})

it('ignores historical activity replay and delayed events older than the snapshot', async () => {
  const empty = snapshot()
  empty.sessionActivities = []
  vi.mocked(runtime.claudeRequest).mockResolvedValue(empty)
  const { result } = renderHook(() => useClaudeHarness())
  await waitFor(() => expect(result.current.loaded).toBe(true))
  const event = vi.mocked(runtime.listenClaudeEvents).mock.calls.at(-1)![0]
  act(() => {
    event({ method: 'session/activity', seq: 8, params: { sessionId: session.id, state: 'running', backgroundTaskCount: 1 } })
    event({ method: 'session/activity', seq: 11, replayed: true, params: { sessionId: session.id, state: 'running', backgroundTaskCount: 1 } })
  })
  expect(result.current.threads[0].status.type).toBe('idle')
})

it('clears activity on disconnect and restores it from the reconnected daemon', async () => {
  const { result } = renderHook(() => useClaudeHarness())
  await waitFor(() => expect(result.current.loaded).toBe(true))
  const transport = vi.mocked(runtime.listenClaudeTransport).mock.calls.at(-1)![0]
  act(() => transport({ kind: 'disconnected' }))
  expect(result.current.threads[0].status.type).toBe('idle')
  await waitFor(() => expect(result.current.threads[0].status.type).toBe('active'))
})

it('publishes questions, retains pending answers on errors and restores the same card on reconnect', async () => {
  const { result } = renderHook(() => useClaudeHarness())
  await waitFor(() => expect(result.current.loaded).toBe(true))
  const listener = vi.fn()
  const unsubscribe = result.current.onUserInputRequested(listener)
  const event = vi.mocked(runtime.listenClaudeEvents).mock.calls.at(-1)![0]
  const pending = { requestId: 'ask', sessionId: session.id, turnId: 'turn', toolName: 'AskUserQuestion', suggestions: [],
    input: { questions: [{ question: '选择范围？', header: '范围', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] }] } }
  act(() => event({ method: 'approval/requested', seq: 11, params: pending }))
  expect(listener).toHaveBeenCalledTimes(1)
  const request = result.current.approvals[session.id][0]
  expect(request.method).toBe('claude/tool/requestUserInput')
  vi.mocked(runtime.answerClaudeApproval).mockRejectedValueOnce(new Error('fixture disconnected'))
  await act(async () => {
    await expect(result.current.answerApproval(request, { answers: { 'question-0': { answers: ['A', 'B'] } } })).rejects.toThrow('fixture disconnected')
  })
  expect(result.current.approvals[session.id]).toHaveLength(1)
  vi.mocked(runtime.claudeRequest).mockResolvedValue({ ...snapshot(), latestEventSeq: 12, snapshotSeq: 12, pendingApprovals: [pending] })
  const transport = vi.mocked(runtime.listenClaudeTransport).mock.calls.at(-1)![0]
  act(() => transport({ kind: 'disconnected' }))
  await waitFor(() => expect(result.current.approvals[session.id]?.[0]?.method).toBe('claude/tool/requestUserInput'))
  act(() => event({ method: 'approval/requested', seq: 11, replayed: true, params: pending }))
  expect(listener).toHaveBeenCalledTimes(1)
  await act(async () => { await result.current.answerApproval(result.current.approvals[session.id][0], { answers: { 'question-0': { answers: ['A', 'B'] } } }) })
  expect(runtime.answerClaudeApproval).toHaveBeenLastCalledWith('ask', true, { ...pending.input, answers: { '选择范围？': 'A, B' } })
  expect(result.current.approvals[session.id]).toHaveLength(0)
  unsubscribe()
})
