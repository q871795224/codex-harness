// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { textInput, type AppServerEvent, type Thread, type ThreadItem, type Turn } from '../../core/domain/codex'
import { runtime } from '../../core/runtime/bridge'
import { appServer } from '../../core/runtime/appServerClient'
import { useHarness } from './useHarness'
import { asyncUserInputRequest } from './asyncUserInput'

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ listen: vi.fn().mockResolvedValue(() => {}) }),
}))

vi.mock('../../core/runtime/bridge', () => ({
  diagnosticErrorCode: vi.fn(), recordWorkspaceContextDiagnostic: vi.fn(),
  runtime: {
    respond: vi.fn().mockResolvedValue(undefined),
    takeOverCodexThread: vi.fn(),
    recordClientDiagnostic: vi.fn().mockResolvedValue(undefined),
    listWorkspaces: vi.fn().mockResolvedValue([]),
    listThreadStates: vi.fn().mockResolvedValue([]),
    getAppState: vi.fn().mockResolvedValue(null),
    setAppState: vi.fn().mockResolvedValue(undefined),
    setThreadState: vi.fn().mockResolvedValue(undefined),
    mapThreadWorkspaces: vi.fn().mockResolvedValue({}),
    listenEvents: vi.fn().mockResolvedValue(() => {}),
    listenTransport: vi.fn().mockResolvedValue(() => {}),
  },
}))
vi.mock('../../core/runtime/appServerClient', () => ({
  appServer: {
    listThreads: vi.fn(), addQueue: vi.fn().mockResolvedValue(undefined), archiveThread: vi.fn().mockResolvedValue(undefined),
    steerTurn: vi.fn().mockResolvedValue(undefined), startTurn: vi.fn(), updateThreadSettings: vi.fn().mockResolvedValue(undefined),
    interruptTurn: vi.fn().mockResolvedValue(undefined),
    updateThreadMetadata: vi.fn().mockResolvedValue(undefined),
    startThread: vi.fn(), deleteThread: vi.fn().mockResolvedValue(undefined),
    resumeThread: vi.fn(), forkThread: vi.fn(), listQueue: vi.fn().mockResolvedValue({ data: [] }),
  },
}))

const thread = (id: string): Thread => ({
  id, cwd: '/repo', name: id, preview: '', ephemeral: false,
  createdAt: 1, updatedAt: 1, recencyAt: 1, status: { type: 'idle' }, canAcceptDirectInput: true,
})
const page = (id: string) => ({ data: [thread(id)], nextCursor: null })
const resumeResponse = (id: string) => ({
  thread: thread(id), runtimeWorkspaceRoots: ['/repo'], initialTurnsPage: null,
  sandbox: { type: 'dangerFullAccess' as const }, activePermissionProfile: null,
  model: 'test', approvalPolicy: 'never' as const, approvalsReviewer: 'user' as const,
  reasoningEffort: null, serviceTier: null,
})
async function ready() {
  const hook = renderHook(() => useHarness())
  await waitFor(() => expect(hook.result.current.phase).toBe('ready'))
  return hook
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(appServer.listThreads).mockImplementation(async (params) => page(params.archived ? 'archived' : 'active'))
  vi.mocked(appServer.resumeThread).mockImplementation(async (params) => resumeResponse(String(params.threadId)))
})
afterEach(cleanup)

const request = asyncUserInputRequest('active', {
  type: 'agentMessage', id: 'question-1', delivery: 'async',
  questions: [{ title: '如何分发？', options: ['安装包'] }],
})!
const response = { answers: { 'question-0': { answers: ['安装包'] } } }

describe('Codex interjections', () => {
  const running: Turn = { id: 'working-turn', status: 'inProgress', items: [], error: null, startedAt: null, completedAt: null, durationMs: null }
  const input = [textInput('什么进展了')]

  async function runningConversation() {
    vi.mocked(appServer.resumeThread).mockResolvedValue({
      ...resumeResponse('active'),
      initialTurnsPage: { data: [running], nextCursor: null },
      harnessOwnership: { turnId: running.id, owned: true, canTakeOver: false },
    })
    const hook = await ready()
    await act(async () => { await hook.result.current.selectThread('active') })
    return { ...hook, listener: vi.mocked(runtime.listenEvents).mock.calls.at(-1)![0] }
  }

  const userMessage = (clientId: string): ThreadItem => ({ id: 'native-user', type: 'userMessage', clientId, content: input })

  it.each(['item/started', 'item/completed'])('discards the card when %s arrives before the steer reply', async (method) => {
    const { result, listener } = await runningConversation()
    vi.mocked(appServer.steerTurn).mockImplementationOnce(async ({ clientUserMessageId }) => {
      listener({ method, params: { threadId: 'active', turnId: running.id, item: userMessage(clientUserMessageId) } })
    })
    await act(async () => { await result.current.sendMessage(input, 'interject') })
    expect(result.current.details.active.items.some(({ item }) => item.id === 'native-user')).toBe(true)
    expect(result.current.pendingSteers.active ?? []).toEqual([])
    await act(async () => {
      await result.current.stopTurn()
      listener({ method: 'turn/completed', params: { threadId: 'active', turn: { ...running, status: 'interrupted' } } })
    })
    expect(appServer.startTurn).not.toHaveBeenCalled()
  })

  it.each(['item notification', 'completion snapshot', 'resume snapshot'])('filters delivered inputs before restarting using the %s', async (source) => {
    const { result, listener } = await runningConversation()
    await act(async () => { await result.current.sendMessage(input, 'interject') })
    const delivered = userMessage(vi.mocked(appServer.steerTurn).mock.calls[0][0].clientUserMessageId)
    await act(async () => { await result.current.sendMessage(input, 'interject') })
    expect(result.current.pendingSteers.active).toHaveLength(2)
    if (source === 'resume snapshot') {
      vi.mocked(appServer.resumeThread).mockResolvedValueOnce({
        ...resumeResponse('active'),
        initialTurnsPage: { data: [{ ...running, items: [delivered] }], nextCursor: null },
        harnessOwnership: { turnId: running.id, owned: true, canTakeOver: false },
      })
      await act(async () => { await result.current.selectThread('active') })
      expect(result.current.pendingSteers.active).toHaveLength(1)
    }
    vi.mocked(appServer.startTurn).mockResolvedValueOnce({ turn: { ...running, id: 'restarted-turn' } })
    await act(async () => {
      await result.current.stopTurn()
      if (source === 'item notification') {
        listener({ method: 'item/completed', params: { threadId: 'active', turnId: running.id, item: delivered } })
      }
      listener({ method: 'turn/completed', params: {
        threadId: 'active',
        turn: { ...running, status: 'interrupted', items: source === 'completion snapshot' ? [delivered] : [] },
      } })
    })
    expect(appServer.startTurn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ threadId: 'active', input }))
    expect(result.current.pendingSteers.active ?? []).toEqual([])
  })

  it('does not show a card when the steer reply arrives after the turn ends', async () => {
    const { result, listener } = await runningConversation()
    vi.mocked(appServer.steerTurn).mockImplementationOnce(async () => {
      listener({ method: 'turn/completed', params: { threadId: 'active', turn: { ...running, status: 'completed' } } })
    })
    await act(async () => { await result.current.sendMessage(input, 'interject') })
    expect(result.current.pendingSteers.active ?? []).toEqual([])
    expect(appServer.startTurn).not.toHaveBeenCalled()
  })

  it('clears stale cards when the turn finishes normally after a stop request', async () => {
    const { result, listener } = await runningConversation()
    await act(async () => { await result.current.sendMessage(input, 'interject') })
    await act(async () => {
      await result.current.stopTurn()
      listener({ method: 'turn/completed', params: { threadId: 'active', turn: { ...running, status: 'completed' } } })
    })
    expect(appServer.startTurn).not.toHaveBeenCalled()
    expect(result.current.pendingSteers.active ?? []).toEqual([])
  })
})

describe('async question submission', () => {
  const activeResponse = (owned: boolean) => ({
    ...resumeResponse('active'),
    initialTurnsPage: { data: [{ id: 'working-turn', status: 'inProgress' as const, items: [], error: null, startedAt: null, completedAt: null, durationMs: null }], nextCursor: null },
    harnessOwnership: { turnId: 'working-turn', owned, canTakeOver: !owned },
  })

  it('can answer an async question after a fresh mount recovers its running turn', async () => {
    vi.mocked(appServer.resumeThread).mockResolvedValue(activeResponse(true))
    const { result } = await ready()
    await act(async () => { await result.current.selectThread('active') })
    expect(result.current.currentForeignActive).toBe(false)
    await act(async () => { await result.current.answerApproval(request, response) })
    expect(appServer.steerTurn).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'active', expectedTurnId: 'working-turn' }))
    expect(appServer.startTurn).not.toHaveBeenCalled()
    await act(async () => { await result.current.stopTurn() })
    expect(appServer.interruptTurn).toHaveBeenCalledWith('active', 'working-turn')
  })

  it('keeps a live other instance read-only until explicit takeover', async () => {
    vi.mocked(appServer.resumeThread).mockResolvedValue(activeResponse(false))
    vi.mocked(runtime.takeOverCodexThread).mockResolvedValue(activeResponse(true))
    const { result } = await ready()
    await act(async () => { await result.current.selectThread('active') })
    expect(result.current.currentForeignActive).toBe(true)
    expect(result.current.canTakeOverCurrentThread).toBe(true)
    await act(async () => { await expect(result.current.answerApproval(request, response)).rejects.toThrow('其他客户端') })
    await act(async () => { await result.current.takeOverThread() })
    expect(runtime.takeOverCodexThread).toHaveBeenCalledWith('active', 'working-turn')
    expect(result.current.currentForeignActive).toBe(false)
    expect(result.current.canTakeOverCurrentThread).toBe(false)
    await act(async () => { await result.current.answerApproval(request, response) })
    expect(appServer.steerTurn).toHaveBeenCalledOnce()
  })

  it('deduplicates daemon-replayed requests and removes them when resolved', async () => {
    const { result } = await ready()
    const listener = vi.mocked(runtime.listenEvents).mock.calls.at(-1)![0]
    const event = { id: 'q1', method: 'item/tool/requestUserInput', params: { threadId: 'active', turnId: 'working-turn' } }
    await act(async () => { listener(event); listener(event) })
    expect(result.current.approvals.active).toHaveLength(1)
    await act(async () => { listener({ method: 'serverRequest/resolved', params: { threadId: 'active', requestId: 'q1' } }) })
    expect(result.current.approvals.active).toEqual([])
  })

  it.each(['completed', 'interrupted', 'failed'])('clears synchronous questions for a %s turn without a resolved notification', async (status) => {
    const { result } = await ready()
    const listener = vi.mocked(runtime.listenEvents).mock.calls.at(-1)![0]
    await act(async () => {
      listener({ id: 'old', method: 'item/tool/requestUserInput', params: { threadId: 'active', turnId: 'old-turn' } })
      listener({ id: 'new', method: 'item/tool/requestUserInput', params: { threadId: 'active', turnId: 'new-turn' } })
      listener({ id: 'other', method: 'item/tool/requestUserInput', params: { threadId: 'other', turnId: 'old-turn' } })
    })
    expect(result.current.approvals.active).toHaveLength(2)
    await act(async () => {
      listener({ method: 'turn/completed', params: { threadId: 'active', turn: {
        id: 'old-turn', status, items: [], error: null,
      } } })
    })
    expect(result.current.approvals.active.map((request) => request.id)).toEqual(['new'])
    expect(result.current.approvals.other.map((request) => request.id)).toEqual(['other'])
  })

  it('starts a turn in the originating thread even after selection changes', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.selectThread('active') })
    await act(async () => { await result.current.selectThread('other') })
    vi.mocked(appServer.startTurn).mockResolvedValueOnce({ turn: { id: 'answer-turn', status: 'inProgress', items: [], error: null, startedAt: null, completedAt: null, durationMs: null } })
    await act(async () => { await result.current.answerApproval(request, response) })
    expect(appServer.startTurn).toHaveBeenCalledWith(expect.objectContaining({
      threadId: 'active', input: [expect.objectContaining({ type: 'text', text: '问题：如何分发？\n回答：安装包' })],
    }))
    expect(runtime.respond).not.toHaveBeenCalled()
  })

  it('steers an owned active turn without starting another turn or responding to an RPC', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.selectThread('active') })
    vi.mocked(appServer.startTurn).mockResolvedValueOnce({ turn: { id: 'working-turn', status: 'inProgress', items: [], error: null, startedAt: null, completedAt: null, durationMs: null } })
    await act(async () => { await result.current.startTurnInThread('active', '检查依赖') })
    await act(async () => { await result.current.answerApproval(request, response) })
    expect(appServer.steerTurn).toHaveBeenCalledWith(expect.objectContaining({
      threadId: 'active', expectedTurnId: 'working-turn',
      input: [expect.objectContaining({ text: '问题：如何分发？\n回答：安装包' })],
    }))
    expect(appServer.startTurn).toHaveBeenCalledTimes(1)
    expect(runtime.respond).not.toHaveBeenCalled()
  })

  it('propagates send failures so the card can remain open for retry', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.selectThread('active') })
    vi.mocked(appServer.startTurn).mockRejectedValueOnce(new Error('offline'))
    await act(async () => { await expect(result.current.answerApproval(request, response)).rejects.toThrow('offline') })
    expect(runtime.respond).not.toHaveBeenCalled()
  })

  it('refuses to steer a turn owned by another client', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.selectThread('active') })
    const listener = vi.mocked(runtime.listenEvents).mock.calls.at(-1)![0]
    await act(async () => { listener({ method: 'turn/started', params: {
      threadId: 'active', turn: { id: 'foreign-turn', status: 'inProgress', items: [], error: null },
    } } as AppServerEvent) })
    await act(async () => { await expect(result.current.answerApproval(request, response)).rejects.toThrow('其他客户端') })
    expect(appServer.steerTurn).not.toHaveBeenCalled()
    expect(appServer.startTurn).not.toHaveBeenCalled()
  })

  it('preserves the synchronous server-request response path', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.answerApproval({ ...request, method: 'item/tool/requestUserInput' }, response) })
    expect(runtime.respond).toHaveBeenCalledWith(request.id, response, {
      threadId: 'active', turnId: undefined, method: 'item/tool/requestUserInput',
    })
    expect(appServer.startTurn).not.toHaveBeenCalled()
  })
})


describe('SeaTalk addressed input', () => {
  it('resumes the target session and preserves its settings without switching the desktop selection', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.selectThread('active') })
    vi.mocked(appServer.resumeThread).mockResolvedValue({ ...resumeResponse('mobile-target'), model: 'target-model' })
    vi.mocked(appServer.startTurn).mockResolvedValue({ turn: { id: 'remote-turn' } } as never)
    await act(async () => { await result.current.sendRemoteMessage('mobile-target', 'continue here') })
    expect(result.current.selectedThreadId).toBe('active')
    expect(appServer.startTurn).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'mobile-target', cwd: '/repo', sandboxPolicy: { type: 'dangerFullAccess' }, turnTrigger: 'seatalk', input: [expect.objectContaining({ text: 'continue here' })] }))
  })

  it('queues additional mobile input into an owned active turn and rejects a foreign turn', async () => {
    const { result } = await ready()
    const working = { ...resumeResponse('active'), initialTurnsPage: { data: [{ id: 'running', status: 'inProgress' as const, items: [], error: null, startedAt: null, completedAt: null, durationMs: null }], nextCursor: null }, harnessOwnership: { turnId: 'running', owned: true, canTakeOver: false } }
    vi.mocked(appServer.resumeThread).mockResolvedValue(working)
    await act(async () => { await result.current.sendRemoteMessage('active', 'next task') })
    expect(appServer.addQueue).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'active', input: [expect.objectContaining({ text: 'next task' })] }))
    expect(appServer.startTurn).not.toHaveBeenCalled()
    vi.mocked(appServer.resumeThread).mockResolvedValue({ ...working, harnessOwnership: { turnId: 'running', owned: false, canTakeOver: true } })
    await act(async () => { await expect(result.current.sendRemoteMessage('active', 'another task')).rejects.toThrow('其他客户端') })
    expect(appServer.addQueue).toHaveBeenCalledTimes(1)
  })

  it('propagates native stop and approval failures to the mobile acknowledgement', async () => {
    const { result } = await ready()
    const working = { ...resumeResponse('active'), initialTurnsPage: { data: [{ id: 'running', status: 'inProgress' as const, items: [], error: null, startedAt: null, completedAt: null, durationMs: null }], nextCursor: null }, harnessOwnership: { turnId: 'running', owned: true, canTakeOver: false } }
    vi.mocked(appServer.resumeThread).mockResolvedValue(working)
    vi.mocked(appServer.interruptTurn).mockRejectedValueOnce(new Error('disconnected'))
    await act(async () => { await expect(result.current.stopRemoteTurn('active')).rejects.toThrow('disconnected') })
    vi.mocked(runtime.respond).mockRejectedValueOnce(new Error('expired'))
    await act(async () => { await expect(result.current.answerApproval({ id: 'req', threadId: 'active', method: 'item/commandExecution/requestApproval', params: {} }, 'accept', true)).rejects.toThrow('expired') })
  })
})
