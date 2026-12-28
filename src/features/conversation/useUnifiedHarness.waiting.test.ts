// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Thread } from '../../core/domain/codex'
import { runtime } from '../../core/runtime/bridge'
import { appServer } from '../../core/runtime/appServerClient'
import { useUnifiedHarness } from './useUnifiedHarness'
import { notifications } from '../../core/notifications/service'

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ listen: vi.fn().mockResolvedValue(() => {}) }),
}))

vi.mock('../../core/runtime/bridge', () => ({
  diagnosticErrorCode: vi.fn(), recordWorkspaceContextDiagnostic: vi.fn(),
  runtime: {
    superbotRequest: vi.fn().mockResolvedValue([]),
    recordClientDiagnostic: vi.fn().mockResolvedValue(undefined),
    listenClaudeEvents: vi.fn().mockResolvedValue(() => {}),
    listenClaudeTransport: vi.fn().mockResolvedValue(() => {}),
    claudeRuntimeStatus: vi.fn().mockResolvedValue({ available: false }),
    listClaudeSessions: vi.fn(),
    relayWorkspaceDirectory: vi.fn(),
    listClaudeModels: vi.fn(),
    upsertClaudeSession: vi.fn(),
    listWorkspaces: vi.fn().mockResolvedValue([]),
    listThreadStates: vi.fn().mockResolvedValue([]),
    getAppState: vi.fn().mockImplementation(async key => key === 'claude.sessionSettings'
      ? JSON.stringify({ 'claude:active': { model: 'fixture-model', effort: null, permissionMode: 'bypassPermissions' } }) : null),
    setAppState: vi.fn().mockResolvedValue(undefined),
    setThreadState: vi.fn().mockResolvedValue(undefined),
    mapThreadWorkspaces: vi.fn().mockResolvedValue({}),
    listenEvents: vi.fn().mockResolvedValue(() => {}),
    listenTransport: vi.fn().mockResolvedValue(() => {}),
    stopClaudeSession: vi.fn().mockResolvedValue(undefined),
    readClaudeContext: vi.fn().mockResolvedValue(null),
    startClaudeTurn: vi.fn().mockResolvedValue(undefined),
  },
}))
vi.mock('../../core/runtime/appServerClient', () => ({
  appServer: {
    listThreads: vi.fn(), archiveThread: vi.fn().mockResolvedValue(undefined),
    startTurn: vi.fn(), addQueue: vi.fn().mockResolvedValue(undefined), steerTurn: vi.fn().mockResolvedValue(undefined), updateThreadSettings: vi.fn().mockResolvedValue(undefined),
    updateThreadMetadata: vi.fn().mockResolvedValue(undefined),
    startThread: vi.fn(), deleteThread: vi.fn().mockResolvedValue(undefined),
    resumeThread: vi.fn(), listQueue: vi.fn().mockResolvedValue({ data: [] }),
    readThread: vi.fn(), listConversationTurns: vi.fn(), listTurns: vi.fn(), unarchiveThread: vi.fn().mockResolvedValue(undefined),
  },
}))

const thread = (id: string): Thread => ({
  id, cwd: '/repo', name: id, preview: '', ephemeral: false,
  createdAt: 1, updatedAt: 1, recencyAt: 1, status: { type: 'idle' }, canAcceptDirectInput: true,
})
const resumeResponse = (id: string) => ({
  thread: thread(id), approvalPolicy: 'never' as const, approvalsReviewer: 'user' as const,
  model: 'test', reasoningEffort: null, serviceTier: null,
  sandbox: { type: 'dangerFullAccess' as const }, runtimeWorkspaceRoots: [], activePermissionProfile: null,
})
const page = (id: string) => ({ data: [thread(id)], nextCursor: null })
async function ready() {
  const hook = renderHook(() => useUnifiedHarness())
  await waitFor(() => expect(hook.result.current.phase).toBe('ready'))
  await waitFor(() => expect(hook.result.current.threads.some((thread) => thread.id === 'claude:active')).toBe(true))
  return hook
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(runtime.superbotRequest).mockResolvedValue([])
  vi.mocked(appServer.unarchiveThread).mockResolvedValue(undefined)
  vi.mocked(runtime.listClaudeSessions).mockImplementation(async (archived = false) => [{
    id: archived ? 'claude:archived' : 'claude:active', archived,
    providerSessionId: null, title: 'test', cwd: '/repo', createdAt: 1, updatedAt: 1,
  }])
  vi.mocked(appServer.listThreads).mockReset()
  vi.mocked(appServer.startTurn).mockReset()
  vi.mocked(appServer.listThreads).mockImplementation(async (params) => page(params.archived ? 'archived' : 'active'))
})
afterEach(cleanup)

describe('waiting indicators', () => {
  it('creates a relay in the selected provider and shows feedback for Superbot', async () => {
    const cwd = '/data/workspaces/relay'
    vi.mocked(runtime.relayWorkspaceDirectory).mockResolvedValue(cwd)
    vi.mocked(runtime.claudeRuntimeStatus).mockResolvedValue({ available: true } as Awaited<ReturnType<typeof runtime.claudeRuntimeStatus>>)
    vi.mocked(runtime.listClaudeModels).mockResolvedValue({ models: [{
      value: 'default', resolvedModel: 'fixture-model', displayName: 'Fixture', description: '',
      supportsEffort: false, supportedEffortLevels: [], supportsAdaptiveThinking: false,
      supportsFastMode: false, supportsAutoMode: false,
    }] })
    vi.mocked(runtime.upsertClaudeSession).mockImplementation(async input => ({
      id: input.id, cwd: input.cwd, title: input.title, providerSessionId: null, harnessRelay: input.relay,
      archived: false, createdAt: 1, updatedAt: 1,
    }))
    vi.mocked(appServer.startThread).mockResolvedValue({
      ...resumeResponse('codex-relay'), thread: { ...thread('codex-relay'), cwd, harnessRelay: true },
    })
    const { result } = await ready()

    await act(async () => { await result.current.createRelayThread('codex') })
    expect(appServer.startThread).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cwd }))
    expect(result.current.currentThread).toMatchObject({ id: 'codex-relay', harnessRelay: true })

    await act(async () => { await result.current.createRelayThread('claude') })
    expect(result.current.selectedProvider).toBe('claude')
    expect(result.current.currentThread).toMatchObject({ cwd, harnessRelay: true })
    expect(runtime.upsertClaudeSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cwd, relay: true }))

    const previousId = result.current.selectedThreadId
    const feedback = vi.spyOn(notifications, 'showFeedback')
    try {
      await act(async () => { await result.current.createRelayThread('superbot') })
      expect(feedback).toHaveBeenCalledWith(expect.objectContaining({ title: 'Superbot 暂不支持路由会话', level: 'info' }))
      expect(result.current.selectedThreadId).toBe(previousId)
      expect(appServer.startThread).toHaveBeenCalledTimes(1)
      expect(runtime.upsertClaudeSession).toHaveBeenCalledTimes(1)
      expect(runtime.superbotRequest).not.toHaveBeenCalledWith({ type: 'create' })
    } finally {
      feedback.mockRestore()
      vi.mocked(runtime.claudeRuntimeStatus).mockResolvedValue({ available: false } as Awaited<ReturnType<typeof runtime.claudeRuntimeStatus>>)
    }
  })

  it('opens and creates cloud sessions without routing them into Codex or Claude', async () => {
    const remote = { id: 'remote', title: 'Superbot', status: 'active', read_only: false, run_config: {}, runtime_id: 'cloud', created_at: '2026-11-17T08:00:00Z', updated_at: '2026-11-17T08:00:00Z' }
    vi.mocked(runtime.superbotRequest).mockImplementation(async request => {
      if (request.type === 'list') return [remote]
      if (request.type === 'create') return { ...remote, id: 'new' }
      if (request.type === 'read') return { session: remote, page: { messages: [], has_more: false, next_cursor: null }, pending: {}, events: [] }
      return {}
    })
    const { result } = await ready()
    await waitFor(() => expect(result.current.superbot.loaded).toBe(true))
    vi.mocked(appServer.resumeThread).mockClear()
    await act(async () => { await result.current.selectThread('superbot:remote') })
    expect(result.current.selectedProvider).toBe('superbot')
    expect(result.current.currentThread?.cwd).toBe('')
    expect(appServer.resumeThread).not.toHaveBeenCalled()
    await expect(result.current.sendMessage([{ type: 'text', text: 'must not leak', text_elements: [] }], 'queue')).rejects.toThrow('Superbot')
    await expect(result.current.changeThreadWorkspace('superbot:remote', '/repo')).rejects.toThrow('云端')
    expect(appServer.startTurn).not.toHaveBeenCalled()
    expect(runtime.startClaudeTurn).not.toHaveBeenCalled()
    await act(async () => { await result.current.createThread('superbot') })
    expect(result.current.selectedThreadId).toBe('superbot:new')
    expect(runtime.superbotRequest).toHaveBeenCalledWith({ type: 'create' })
  })

  it('dispatches delayed messages to their original provider after switching conversations', async () => {
    const { result } = await ready()
    const input = [{ type: 'text' as const, text: 'later', text_elements: [] }]
    vi.mocked(appServer.startTurn).mockResolvedValueOnce({ turn: {
      id: 'delayed', status: 'inProgress', items: [], error: null,
      startedAt: null, completedAt: null, durationMs: null,
    } })
    await act(async () => { await result.current.selectThread('claude:active') })
    await act(async () => { await result.current.sendMessage(input, 'queue', [], undefined, 'active') })
    expect(appServer.startTurn).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'active', input }))
    expect(runtime.startClaudeTurn).not.toHaveBeenCalled()
    expect(result.current.selectedThreadId).toBe('claude:active')
    await act(async () => { await result.current.selectThread('active') })
    await act(async () => { await result.current.sendMessage(input, 'queue', [], undefined, 'claude:active') })
    expect(runtime.startClaudeTurn).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'claude:active', input }))
    expect(appServer.startTurn).toHaveBeenCalledTimes(1)
    expect(result.current.selectedThreadId).toBe('active')
  })

  it('emits message submission only when sending, not when switching conversations', async () => {
    const { result } = await ready()
    const activity = vi.fn()
    const unsubscribe = result.current.onMessageSubmitted(activity)
    await act(async () => { await result.current.selectThread('active') })
    expect(activity).not.toHaveBeenCalled()
    vi.mocked(appServer.startTurn).mockResolvedValueOnce({ turn: {
      id: 'new-turn', status: 'inProgress', items: [], error: null,
      startedAt: null, completedAt: null, durationMs: null,
    } })
    await act(async () => { await result.current.sendMessage([{ type: 'text', text: 'hello', text_elements: [] }], 'interject') })
    expect(activity).toHaveBeenCalledWith('active')
    await act(async () => { await result.current.selectThread('claude:active') })
    expect(activity).toHaveBeenCalledTimes(1)
    expect(activity).toHaveBeenLastCalledWith('active')
    unsubscribe()
  })

  it('keeps Claude sidebar and stop controls active after the foreground turn ends', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.selectThread('claude:active') })
    const listener = vi.mocked(runtime.listenClaudeEvents).mock.calls.at(-1)![0]
    await act(async () => {
      listener({ method: 'turn/started', params: { sessionId: 'claude:active', turnId: 'first' } })
      listener({ method: 'session/activity', seq: 10, params: { sessionId: 'claude:active', state: 'idle', backgroundTaskCount: 2 } })
      listener({ method: 'turn/completed', params: { sessionId: 'claude:active', turnId: 'first' } })
    })
    expect(result.current.activeTurnId).toBeNull()
    expect(result.current.currentDetail?.turns[0].status).toBe('completed')
    expect(result.current.workingThreadIds['claude:active']).toBe(true)
    expect(result.current.isCurrentWorking).toBe(true)
    expect(result.current.isCurrentBackgroundWorking).toBe(true)
    await act(async () => { await result.current.stopTurn() })
    expect(runtime.stopClaudeSession).toHaveBeenCalledExactlyOnceWith('claude:active')
    expect(result.current.isCurrentWorking).toBe(true) // A control ACK is not a stop confirmation.
    await act(async () => {
      listener({ method: 'session/activity', seq: 11, params: { sessionId: 'claude:active', state: 'idle', backgroundTaskCount: 0 } })
    })
    expect(result.current.workingThreadIds['claude:active']).toBeUndefined()
    expect(result.current.isCurrentWorking).toBe(false)
  })

  it('tracks SDK work and action requests that resume without a new user turn', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.selectThread('claude:active') })
    const listener = vi.mocked(runtime.listenClaudeEvents).mock.calls.at(-1)![0]
    await act(async () => {
      listener({ method: 'session/activity', seq: 10, params: { sessionId: 'claude:active', state: 'running', backgroundTaskCount: 0 } })
    })
    expect(result.current.activeTurnId).toBeNull()
    expect(result.current.isCurrentWorking).toBe(true)
    await act(async () => {
      listener({ method: 'session/activity', seq: 11, params: { sessionId: 'claude:active', state: 'requires_action', backgroundTaskCount: 0 } })
    })
    expect(result.current.waitingThreadIds['claude:active']).toBe(true)
    await act(async () => {
      listener({ method: 'session/activity', seq: 12, params: { sessionId: 'claude:active', state: 'idle', backgroundTaskCount: 0 } })
    })
    expect(result.current.isCurrentWorking).toBe(false)
    expect(result.current.waitingThreadIds['claude:active']).toBeUndefined()
  })

  it.each(['item/commandExecution/requestApproval', 'item/tool/requestUserInput'])('tracks %s independently of thread selection until resolved', async (method) => {
    const { result } = await ready()
    const listener = vi.mocked(runtime.listenEvents).mock.calls.at(-1)![0]
    await act(async () => { listener({ id: 'request', method, params: { threadId: 'active', turnId: 'turn-1' } }) })
    expect(result.current.waitingThreadIds.active).toBe(true)
    await act(async () => { listener({ method: 'serverRequest/resolved', params: { threadId: 'active', requestId: 'request' } }) })
    expect(result.current.waitingThreadIds.active).toBeUndefined()
  })

  it('tracks an async question while a different conversation is selected and clears it after an answer', async () => {
    const { result } = await ready()
    vi.mocked(appServer.resumeThread).mockResolvedValue(resumeResponse('active'))
    await act(async () => { await result.current.selectThread('active') })
    const listener = vi.mocked(runtime.listenEvents).mock.calls.at(-1)![0]
    await act(async () => {
      listener({ method: 'turn/started', params: { threadId: 'active', turn: { id: 'turn-1', status: 'inProgress', items: [], error: null } } })
      listener({ method: 'item/completed', params: { threadId: 'active', turnId: 'turn-1', item: {
        type: 'agentMessage', id: 'question', delivery: 'async', questions: [{ title: '名称？' }],
      } } })
    })
    await act(async () => { await result.current.selectThread('claude:active') })
    expect(result.current.waitingThreadIds.active).toBe(true)
    await act(async () => { listener({ method: 'item/completed', params: { threadId: 'active', turnId: 'turn-1', item: {
      type: 'userMessage', id: 'answer', content: [{ type: 'text', text: '问题：名称？\n回答：测试名称', text_elements: [] }],
    } } }) })
    expect(result.current.waitingThreadIds.active).toBeUndefined()
  })
})

it('emits accepted user messages after send succeeds, keeping failed sends and agent replies separate', async () => {
  const {result}=await ready()
  const accepted=vi.fn()
  const stop=result.current.onMessageAccepted(accepted)
  await act(async () => { await result.current.selectThread('active') })
  const event=vi.mocked(runtime.listenEvents).mock.calls.at(-1)![0]
  act(() => event({method:'item/completed',params:{threadId:'active',turnId:'old',item:{type:'agentMessage',id:'old',text:'Agent 回复'}}}))
  expect(accepted).not.toHaveBeenCalled()
  vi.mocked(appServer.startTurn).mockRejectedValueOnce(new Error('send failed'))
  await act(async () => {
    await expect(result.current.sendMessage([{type:'text',text:'hello',text_elements:[]}],'interject')).rejects.toThrow('send failed')
  })
  expect(accepted).not.toHaveBeenCalled()
  vi.mocked(appServer.startTurn).mockResolvedValueOnce({turn:{id:'new-turn',status:'inProgress',items:[],error:null,startedAt:null,completedAt:null,durationMs:null}})
  await act(async () => { await result.current.sendMessage([{type:'text',text:'hello',text_elements:[]}],'interject') })
  expect(accepted).toHaveBeenCalledExactlyOnceWith('active')
  await act(async () => { await result.current.selectThread('claude:active') })
  act(() => vi.mocked(runtime.listenClaudeEvents).mock.calls.at(-1)![0]({method:'turn/started',params:{sessionId:'claude:active',turnId:'turn-c'}}))
  await act(async () => { await result.current.sendMessage([{type:'text',text:'queued',text_elements:[]}],'queue') })
  expect(accepted.mock.calls.map(([id])=>id)).toEqual(['active','claude:active'])
  stop()
})

it('opens an unlisted old Codex session and loads its history', async () => {
  const { result } = await ready()
  vi.mocked(appServer.resumeThread).mockResolvedValue(resumeResponse('old-session'))
  vi.mocked(appServer.readThread).mockResolvedValue({ thread: thread('old-session') })
  await act(async () => { await result.current.openThread('old-session') })
  expect(result.current.currentThread?.id).toBe('old-session')
  expect(result.current.currentDetail?.thread.id).toBe('old-session')
  expect(result.current.viewMode).toBe('active')
  expect(appServer.startTurn).not.toHaveBeenCalled()
})

it('opens an archived Codex session read-only from an active view', async () => {
  const { result } = await ready()
  vi.mocked(appServer.resumeThread).mockClear()
  vi.mocked(appServer.readThread).mockResolvedValue({ thread: thread('archived') })
  vi.mocked(appServer.listConversationTurns).mockResolvedValue({ data: [], nextCursor: null })
  await act(async () => { await result.current.openThread('archived') })
  expect(result.current.currentThread?.id).toBe('archived')
  expect(result.current.currentDetail?.thread.id).toBe('archived')
  expect(result.current.viewMode).toBe('archived')
  expect(appServer.resumeThread).not.toHaveBeenCalled()
  expect(appServer.unarchiveThread).not.toHaveBeenCalled()
})

it('opens archived and active Claude sessions across views without a turn', async () => {
  const { result } = await ready()
  await act(async () => { await result.current.openThread('claude:archived') })
  expect(result.current.currentThread?.id).toBe('claude:archived')
  expect(result.current.currentDetail?.thread.id).toBe('claude:archived')
  expect(result.current.viewMode).toBe('archived')
  await act(async () => { await result.current.openThread('claude:active') })
  expect(result.current.currentThread?.id).toBe('claude:active')
  expect(result.current.currentDetail?.thread.id).toBe('claude:active')
  expect(result.current.viewMode).toBe('active')
  expect(runtime.startClaudeTurn).not.toHaveBeenCalled()
  await act(async () => {
    await expect(result.current.openThread('claude:missing')).rejects.toThrow('Claude 会话不存在')
  })
  expect(result.current.currentThread?.id).toBe('claude:active')
})

it('does not expose the previous new draft flag while switching to another session', async () => {
  const { result } = await ready()
  vi.mocked(appServer.startThread).mockResolvedValueOnce(resumeResponse('draft'))
  await act(async () => { await result.current.createThread('codex', '/repo') })
  expect(result.current.isCurrentNewDraft).toBe(true)
  let resume!: (value: ReturnType<typeof resumeResponse>) => void
  vi.mocked(appServer.resumeThread).mockImplementationOnce(() => new Promise(resolve => { resume = resolve }))
  let selection!: Promise<void>
  act(() => { selection = result.current.selectThread('active') })
  await waitFor(() => expect(result.current.selectedThreadId).toBe('active'))
  expect(result.current.isCurrentNewDraft).toBe(false)
  await act(async () => { resume(resumeResponse('active')); await selection })
  expect(result.current.isCurrentNewDraft).toBe(false)
})

it.each([false, true])('sends the first workbench turn with agent settings and the requested YOLO mode: %s', async (yolo) => {
  const { result } = await ready()
  vi.mocked(appServer.startThread).mockResolvedValueOnce({
    ...resumeResponse('personal'), approvalPolicy: yolo ? 'never' : 'on-request',
    sandbox: yolo ? { type: 'dangerFullAccess' } : { type: 'readOnly', networkAccess: false },
  })
  vi.mocked(appServer.startTurn).mockResolvedValueOnce({ turn: {
    id: 'test', status: 'inProgress', items: [], error: null, startedAt: null, completedAt: null, durationMs: null,
  } })
  await act(async () => {
    const id = await result.current.createThread('codex', '/repo', false, {
      id: 'a', provider: 'codex', model: 'test', effort: 'high', name: 'teacher', description: '',
      instructions: 'teach', archived: false, access: 'isolated-delivery', skills: [],
    }, { yolo })
    await result.current.sendMessage([{ type: 'text', text: 'learn', text_elements: [] }], 'queue', [], 'Day', id)
  })
  expect(appServer.startThread).toHaveBeenCalledWith(expect.objectContaining({
    cwd: '/repo', model: 'test', sandbox: yolo ? 'danger-full-access' : 'read-only',
    approvalPolicy: yolo ? 'never' : 'on-request', config: { model_reasoning_effort: 'high' },
  }))
  expect(appServer.startTurn).toHaveBeenCalledWith(expect.objectContaining({
    threadId: 'personal', cwd: '/repo',
    sandboxPolicy: yolo ? { type: 'dangerFullAccess' } : { type: 'readOnly', networkAccess: false },
  }))
})

it('creates a Claude learning conversation in YOLO while preserving the tutor model and effort', async () => {
  const { result } = await ready()
  vi.mocked(runtime.listClaudeModels).mockResolvedValue({ models: [{
    value: 'tutor', resolvedModel: 'tutor-model', displayName: 'Tutor', description: '',
    supportsEffort: true, supportedEffortLevels: ['high'], supportsAdaptiveThinking: false,
    supportsFastMode: false, supportsAutoMode: false,
  }] })
  vi.mocked(runtime.upsertClaudeSession).mockImplementationOnce(async input => ({
    id: input.id, cwd: input.cwd, title: input.title, providerSessionId: null,
    archived: false, createdAt: 1, updatedAt: 1,
  }))
  vi.mocked(runtime.claudeRuntimeStatus).mockResolvedValueOnce({ available: true } as Awaited<ReturnType<typeof runtime.claudeRuntimeStatus>>)
  let id: string | undefined
  await act(async () => {
    id = await result.current.createThread('claude', '/repo', false, {
      id: 'teacher', provider: 'claude', model: 'tutor', effort: 'high', name: '学习导师', description: '',
      instructions: 'teach', archived: false, access: 'read-only', skills: [],
    }, { yolo: true })
  })
  expect(id).toMatch(/^claude:/)
  expect(runtime.setAppState).toHaveBeenCalledWith('claude.sessionSettings', expect.any(String))
  const saved = vi.mocked(runtime.setAppState).mock.calls.filter(([key]) => key === 'claude.sessionSettings').at(-1)![1]
  expect(JSON.parse(saved)[id!]).toMatchObject({ model: 'tutor-model', effort: 'high', permissionMode: 'bypassPermissions' })
})
