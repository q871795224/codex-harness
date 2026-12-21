import { notifications } from '../../core/notifications/service'
// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppServerEvent, Thread, Turn } from '../../core/domain/codex'
import { runtime } from '../../core/runtime/bridge'
import { appServer } from '../../core/runtime/appServerClient'
import { relayTree } from '../navigation/relayTree'
import { useHarness } from './useHarness'
import * as messageReferences from './messageReferences'

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ listen: vi.fn().mockResolvedValue(() => {}) }),
}))

vi.mock('../../core/runtime/bridge', () => ({
  diagnosticErrorCode: vi.fn(), recordWorkspaceContextDiagnostic: vi.fn(),
  runtime: {
    recordClientDiagnostic: vi.fn().mockResolvedValue(undefined),
    projectDocThreadBinding: vi.fn().mockResolvedValue(null),
    assistantWorkspaceDirectory: vi.fn().mockResolvedValue('/data/workspaces/assistant'),
    routerWorkspaceDirectory: vi.fn().mockResolvedValue('/neutral'),
    listWorkspaces: vi.fn().mockResolvedValue([]),
    listThreadStates: vi.fn().mockResolvedValue([]),
    getAppState: vi.fn().mockResolvedValue(null),
    setAppState: vi.fn().mockResolvedValue(undefined),
    setThreadState: vi.fn().mockResolvedValue(undefined),
    mapThreadWorkspaces: vi.fn().mockResolvedValue({}),
    listenEvents: vi.fn().mockResolvedValue(() => {}),
    listenAsyncWaitStarted: vi.fn().mockResolvedValue(() => {}),
    listenTransport: vi.fn().mockResolvedValue(() => {}),
  },
}))
vi.mock('../../core/runtime/appServerClient', () => ({
  appServer: {
    listThreads: vi.fn(), archiveThread: vi.fn().mockResolvedValue(undefined),
    startTurn: vi.fn(), addQueue: vi.fn().mockResolvedValue(undefined), steerTurn: vi.fn().mockResolvedValue(undefined), updateThreadSettings: vi.fn().mockResolvedValue(undefined),
    updateThreadMetadata: vi.fn().mockResolvedValue(undefined),
    startThread: vi.fn(), deleteThread: vi.fn().mockResolvedValue(undefined),
    resumeThread: vi.fn(), listQueue: vi.fn().mockResolvedValue({ data: [] }),
    readThread: vi.fn(), listConversationTurns: vi.fn(), unarchiveThread: vi.fn().mockResolvedValue(undefined),
  },
}))

const thread = (id: string): Thread => ({
  id, cwd: '/repo', name: id, preview: '', ephemeral: false,
  createdAt: 1, updatedAt: 1, recencyAt: 1, status: { type: 'idle' }, canAcceptDirectInput: true,
})
const turn = (id: string): Turn => ({
  id, status: 'completed', items: [{ id: `item-${id}`, type: 'agentMessage', text: id }],
  error: null, startedAt: 1, completedAt: 2, durationMs: 1,
})
const resumeResponse = (id: string) => ({
  thread: thread(id), approvalPolicy: 'never' as const, approvalsReviewer: 'user' as const,
  model: 'test', reasoningEffort: null, serviceTier: null,
  sandbox: { type: 'dangerFullAccess' as const }, runtimeWorkspaceRoots: [], activePermissionProfile: null,
})
const page = (id: string) => ({ data: [thread(id)], nextCursor: null })
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
async function ready() {
  const hook = renderHook(() => useHarness())
  await waitFor(() => expect(hook.result.current.phase).toBe('ready'))
  return hook
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(appServer.listThreads).mockReset()
  vi.mocked(appServer.startTurn).mockReset()
  vi.mocked(appServer.listThreads).mockImplementation(async (params) => page(params.archived ? 'archived' : 'active'))
})
afterEach(cleanup)

describe('relay child navigation', () => {
  const parent = { ...thread('claude:relay'), provider: 'claude' as const, harnessRelay: true }
  const child = { ...thread('child'), name: 'Relay task', harnessRelayParent: parent.id }

  it('shows a dispatched child under its parent before the catalog catches up', async () => {
    const { result } = await ready()
    const onEvent = vi.mocked(runtime.listenEvents).mock.calls.at(-1)![0]
    const onStarted = vi.mocked(runtime.listenAsyncWaitStarted).mock.calls.at(-1)![0]
    const earlyCatalog = deferred<ReturnType<typeof page>>()
    vi.mocked(appServer.listThreads).mockReturnValueOnce(earlyCatalog.promise)
    vi.mocked(appServer.resumeThread).mockResolvedValueOnce({ ...resumeResponse(child.id), thread: child })

    act(() => onEvent({ method: 'thread/started', params: { thread: thread(child.id) } }))
    await act(async () => { onStarted({ threadId: child.id, turnId: 'first-turn' }) })
    await act(async () => { earlyCatalog.resolve(page('active')) })

    const tree = relayTree([parent, ...result.current.threads])
    expect(tree.childrenOf.get(parent.id)).toEqual([expect.objectContaining({ id: child.id, name: child.name })])
    expect(tree.roots.map((item) => item.id)).toEqual([parent.id, 'active'])
    expect(result.current.selectedThreadId).toBeNull()

    await act(async () => { await result.current.searchThreads('unrelated') })
    expect(result.current.threads.map((item) => item.id)).toEqual(['active'])
    await act(async () => { await result.current.searchThreads('') })
    expect(result.current.threads.map((item) => item.id)).toEqual([child.id, 'active'])

    const indexedChild = { ...child, preview: 'Indexed first turn' }
    vi.mocked(appServer.listThreads).mockResolvedValueOnce({ data: [indexedChild, thread('active')], nextCursor: null })
    await act(async () => { await result.current.refresh() })
    expect(result.current.threads.map((item) => item.id)).toEqual([child.id, 'active'])
    expect(result.current.threads[0]?.preview).toBe(indexedChild.preview)
  })

  it('keeps a newly dispatched child out of the archive view', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.setViewMode('archived') })
    const onStarted = vi.mocked(runtime.listenAsyncWaitStarted).mock.calls.at(-1)![0]
    vi.mocked(appServer.resumeThread).mockResolvedValueOnce({ ...resumeResponse(child.id), thread: child })

    await act(async () => { onStarted({ threadId: child.id, turnId: 'first-turn' }) })

    expect(result.current.threads.map((item) => item.id)).toEqual(['archived'])
  })
})

it('cancels a scheduled transport recovery after a non-retryable size failure', async () => {
  vi.mocked(appServer.resumeThread).mockResolvedValueOnce(resumeResponse('active'))
  const { result, unmount } = await ready()
  await act(async () => { await result.current.selectThread('active') })
  vi.mocked(appServer.resumeThread).mockClear()
  const onTransport = vi.mocked(runtime.listenTransport).mock.calls.at(-1)![0]
  const publish = vi.spyOn(notifications, 'showFeedback')
  vi.useFakeTimers()
  try {
    act(() => {
      onTransport({ kind: 'disconnected', message: 'temporary connection failure' })
      onTransport({ kind: 'disconnected', message: '响应过大', retryable: false })
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(appServer.resumeThread).not.toHaveBeenCalled()
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ title: '会话数据过大，已停止自动恢复。', level: 'error' }))
  } finally {
    unmount()
    vi.useRealTimers()
    publish.mockRestore()
  }
})

describe('archive view navigation', () => {
  it('loads all archive pages so a recently archived old conversation can appear first', async () => {
    const { result } = await ready()
    const oldArchive = { ...thread('recent-reply'), archivedAt: 10 }
    const newArchive = { ...thread('recent-archive'), recencyAt: 1, archivedAt: 100 }
    vi.mocked(appServer.listThreads).mockImplementation(async params => {
      if (!params.archived) return page('active')
      return params.cursor === 'next'
        ? { data: [newArchive], nextCursor: null }
        : { data: [oldArchive], nextCursor: 'next' }
    })
    await act(async () => { await result.current.setViewMode('archived') })
    expect(result.current.threads.map(t => t.id)).toEqual(['recent-reply', 'recent-archive'])
    expect(appServer.listThreads).toHaveBeenCalledWith(expect.objectContaining({ archived: true, cursor: 'next' }))
  })

  it('keeps successful archive notifications silent but reports archive failures', async () => {
    const publish = vi.spyOn(notifications, 'showFeedback')
    const { result } = await ready()
    await act(async () => { await result.current.archiveThread('active') })
    expect(publish).not.toHaveBeenCalledWith(expect.objectContaining({ title: '已归档会话' }))
    vi.mocked(appServer.archiveThread).mockRejectedValueOnce(new Error('offline'))
    await act(async () => { await result.current.archiveThread('other') })
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ title: '无法归档会话', level: 'error' }))
    publish.mockRestore()
  })

  it.each([true, false])('keeps a new local draft when thread/started arrives before start response: %s', async (notificationFirst) => {
    vi.mocked(runtime.listWorkspaces).mockResolvedValueOnce([{ root: '/repo', checkoutRoot: '/repo', name: 'repo', branch: null, sha: null, createdAt: 1, lastOpenedAt: 1 }])
    vi.mocked(appServer.startThread).mockResolvedValue({
      thread: thread('draft'), approvalPolicy: 'never', approvalsReviewer: 'user',
      model: 'test', reasoningEffort: null, serviceTier: null,
      sandbox: { type: 'dangerFullAccess' }, runtimeWorkspaceRoots: ['/repo'], activePermissionProfile: null,
    })
    const { result } = await ready()
    const pending = deferred<ReturnType<typeof page>>()
    vi.mocked(appServer.listThreads).mockReturnValueOnce(pending.promise)
    const listener = vi.mocked(runtime.listenEvents).mock.calls.at(-1)![0]
    await act(async () => {
      if (notificationFirst) listener({ method: 'thread/started', params: { thread: thread('draft') } } as AppServerEvent)
      await result.current.createThread()
      if (!notificationFirst) listener({ method: 'thread/started', params: { thread: thread('draft') } } as AppServerEvent)
    })
    await act(async () => { pending.resolve(page('active')) })
    expect(result.current.selectedThreadId).toBe('draft')
    expect(result.current.currentThread?.id).toBe('draft')
    expect(result.current.threads.map((item) => item.id)).toEqual(['draft', 'active'])
    expect(result.current.details.draft.thread.id).toBe('draft')
    expect(appServer.resumeThread).not.toHaveBeenCalled()
    await act(async () => { await result.current.setViewMode('archived') })
    expect(result.current.threads.map((item) => item.id)).toEqual(['archived'])
    await act(async () => { await result.current.setViewMode('active') })
    expect(result.current.threads.map((item) => item.id)).toEqual(['draft', 'active'])
    vi.mocked(appServer.listThreads).mockResolvedValueOnce({ data: [thread('draft'), thread('active')], nextCursor: null })
    await act(async () => { await result.current.searchThreads('') })
    expect(result.current.threads.filter((item) => item.id === 'draft')).toHaveLength(1)
    await act(async () => {
      listener({ method: 'thread/deleted', params: { threadId: 'draft' } } as AppServerEvent)
      await result.current.searchThreads('')
    })
    expect(result.current.threads.map((item) => item.id)).toEqual(['active'])
  })
  it('switches both ways without restarting bootstrap or subscriptions', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.setViewMode('archived') })
    expect(result.current.viewMode).toBe('archived')
    expect(result.current.threads.map((item) => item.id)).toEqual(['archived'])
    await act(async () => { await result.current.setViewMode('active') })
    expect(result.current.threads.map((item) => item.id)).toEqual(['active'])
    expect(runtime.listWorkspaces).toHaveBeenCalledTimes(1)
    expect(runtime.listenEvents).toHaveBeenCalledTimes(1)
    expect(appServer.listThreads).toHaveBeenCalledTimes(3)
  })

  it('discards a late archive response after returning to active conversations', async () => {
    const { result } = await ready()
    const pending = deferred<ReturnType<typeof page>>()
    vi.mocked(appServer.listThreads).mockImplementation(async (params) => params.archived ? pending.promise : page('active'))
    let entering!: Promise<void>
    act(() => { entering = result.current.setViewMode('archived') })
    expect(result.current.threads).toEqual([])
    await act(async () => { await result.current.setViewMode('active') })
    await act(async () => { pending.resolve(page('archived')); await entering })
    expect(result.current.viewMode).toBe('active')
    expect(result.current.threads.map((item) => item.id)).toEqual(['active'])
  })

  it('does not show active conversations when the archive request fails', async () => {
    const { result } = await ready()
    vi.mocked(appServer.listThreads).mockRejectedValueOnce(new Error('offline'))
    await act(async () => { await result.current.setViewMode('archived') })
    expect(result.current.viewMode).toBe('archived')
    expect(result.current.threads).toEqual([])
    expect(notifications.snapshot().feedback?.details).toContain('offline')
  })

  it('keeps the latest search when responses arrive out of order', async () => {
    const { result } = await ready()
    const pending = deferred<ReturnType<typeof page>>()
    vi.mocked(appServer.listThreads).mockImplementation(async (params) => params.searchTerm === 'old' ? pending.promise : page('new'))
    let searching!: Promise<void>
    act(() => { searching = result.current.searchThreads('old') })
    await act(async () => { await result.current.searchThreads('new') })
    await act(async () => { pending.resolve(page('old')); await searching })
    expect(result.current.threads.map((item) => item.id)).toEqual(['new'])
  })

  it('does not insert a newly started active thread into the archive view', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.setViewMode('archived') })
    const listener = vi.mocked(runtime.listenEvents).mock.calls.at(-1)![0]
    await act(async () => { listener({ method: 'thread/started', params: { thread: thread('new') } } as AppServerEvent) })
    expect(result.current.threads.map((item) => item.id)).toEqual(['archived'])
  })

  it('does not reinsert an archived conversation when its history loads after returning', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.setViewMode('archived') })
    const pending = deferred<Awaited<ReturnType<typeof appServer.readThread>>>()
    vi.mocked(appServer.readThread).mockReturnValue(pending.promise)
    vi.mocked(appServer.listConversationTurns).mockResolvedValue({ data: [], nextCursor: null })
    let selecting!: Promise<void>
    act(() => { selecting = result.current.selectThread('archived') })
    await act(async () => { await result.current.setViewMode('active') })
    await act(async () => {
      pending.resolve({ thread: thread('archived') })
      await selecting
    })
    expect(result.current.details.archived.thread.id).toBe('archived')
    expect(result.current.threads.map((item) => item.id)).toEqual(['active'])
  })

  it('loads an archived conversation read-only without resuming it', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.setViewMode('archived') })
    vi.mocked(appServer.readThread).mockResolvedValue({ thread: thread('archived') })
    vi.mocked(appServer.listConversationTurns).mockResolvedValue({ data: [turn('turn-new'), turn('turn-old')], nextCursor: 'older-page' })
    await act(async () => { await result.current.selectThread('archived') })
    expect(appServer.resumeThread).not.toHaveBeenCalled()
    expect(appServer.readThread).toHaveBeenCalledWith({ threadId: 'archived', includeTurns: false })
    expect(appServer.listConversationTurns).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'archived', limit: 5, sortDirection: 'desc' }))
    const detail = result.current.details.archived
    expect(detail.turns.map((item) => item.id)).toEqual(['turn-old', 'turn-new'])
    expect(detail.items.map((entry) => entry.item.id)).toEqual(['item-turn-old', 'item-turn-new'])
    expect(detail.nextTurnsCursor).toBe('older-page')
    expect(detail.activeTurnId).toBeNull()
    expect(detail.foreignActive).toBe(false)
  })

  it('falls back to read-only loading when resume reports the thread is archived', async () => {
    const { result } = await ready()
    vi.mocked(appServer.resumeThread).mockRejectedValueOnce(new Error('session active is archived. Run `codex unarchive active` to unarchive it first.'))
    vi.mocked(appServer.readThread).mockResolvedValue({ thread: thread('active') })
    vi.mocked(appServer.listConversationTurns).mockResolvedValue({ data: [turn('turn-1')], nextCursor: null })
    const publish = vi.spyOn(notifications, 'showFeedback')
    await act(async () => { await result.current.selectThread('active') })
    expect(appServer.readThread).toHaveBeenCalledWith({ threadId: 'active', includeTurns: false })
    expect(result.current.details.active.thread.id).toBe('active')
    expect(result.current.details.active.turns.map((item) => item.id)).toEqual(['turn-1'])
    expect(publish).not.toHaveBeenCalledWith(expect.objectContaining({ title: '无法恢复会话' }))
    publish.mockRestore()
  })

  it('reopens the conversation in the active view after unarchiving', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.setViewMode('archived') })
    vi.mocked(appServer.readThread).mockResolvedValue({ thread: thread('archived') })
    vi.mocked(appServer.listConversationTurns).mockResolvedValue({ data: [], nextCursor: null })
    await act(async () => { await result.current.selectThread('archived') })
    vi.mocked(appServer.listThreads).mockImplementation(async (params) => params.archived ? { data: [], nextCursor: null } : page('archived'))
    vi.mocked(appServer.resumeThread).mockResolvedValue(resumeResponse('archived'))
    const publish = vi.spyOn(notifications, 'showFeedback')
    await act(async () => { await result.current.unarchiveThread('archived') })
    expect(appServer.unarchiveThread).toHaveBeenCalledWith('archived')
    expect(result.current.viewMode).toBe('active')
    expect(appServer.resumeThread).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'archived' }))
    expect(result.current.currentThread?.id).toBe('archived')
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ title: '已恢复会话' }))
    publish.mockRestore()
  })

  it('keeps the restored conversation when a late thread/unarchived event arrives in the active view', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.setViewMode('archived') })
    vi.mocked(appServer.readThread).mockResolvedValue({ thread: thread('archived') })
    vi.mocked(appServer.listConversationTurns).mockResolvedValue({ data: [], nextCursor: null })
    await act(async () => { await result.current.selectThread('archived') })
    vi.mocked(appServer.listThreads).mockImplementation(async (params) => params.archived ? { data: [], nextCursor: null } : page('archived'))
    vi.mocked(appServer.resumeThread).mockResolvedValue(resumeResponse('archived'))
    await act(async () => { await result.current.unarchiveThread('archived') })
    expect(result.current.viewMode).toBe('active')
    expect(result.current.threads.map((item) => item.id)).toEqual(['archived'])
    const listener = vi.mocked(runtime.listenEvents).mock.calls.at(-1)![0]
    await act(async () => {
      listener({ method: 'thread/unarchived', params: { threadId: 'archived' } } as AppServerEvent)
    })
    expect(result.current.threads.map((item) => item.id)).toEqual(['archived'])
    expect(result.current.currentThread?.id).toBe('archived')
  })

  it('preserves the search filter when switching views and refreshing', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.searchThreads('delivery') })
    await act(async () => { await result.current.setViewMode('archived') })
    await act(async () => { await result.current.refresh() })
    expect(appServer.listThreads).toHaveBeenLastCalledWith(expect.objectContaining({ archived: true, searchTerm: 'delivery' }))
  })
})


describe('draft lifecycle and first-turn catalog refresh', () => {
  async function draft() {
    vi.mocked(runtime.listWorkspaces).mockResolvedValueOnce([{ root: '/repo', checkoutRoot: '/repo', name: 'repo', branch: null, sha: null, createdAt: 1, lastOpenedAt: 1 }])
    vi.mocked(appServer.startThread).mockImplementation(async (params) => ({
      thread: { ...thread(params.cwd === '/other' ? 'replacement' : 'draft'), cwd: String(params.cwd) },
      approvalPolicy: 'never', approvalsReviewer: 'user', model: 'test', reasoningEffort: null,
      serviceTier: null, sandbox: { type: 'dangerFullAccess' }, runtimeWorkspaceRoots: [String(params.cwd)],
      activePermissionProfile: null,
    }))
    const hook = await ready()
    await act(async () => { await hook.result.current.createThread('/repo') })
    return hook
  }
  const accepted = { turn: { id: 'turn-1', status: 'inProgress' as const, items: [], error: null, startedAt: 1, completedAt: null, durationMs: null } }
  const input = [{ type: 'text' as const, text: 'usage analysis', text_elements: [] }]

  it('sends to an explicit background draft and preserves the selected conversation through start, queue and steer', async () => {
    const { result } = await draft()
    act(() => { result.current.setThreadDraftContent('draft', true) })
    vi.mocked(appServer.resumeThread).mockResolvedValueOnce(resumeResponse('active'))
    await act(async () => { await result.current.selectThread('active') })
    vi.mocked(appServer.startTurn).mockResolvedValueOnce(accepted)
    await act(async () => { await result.current.sendMessage(input, 'queue', [], undefined, 'draft') })
    expect(appServer.startTurn).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'draft', input }))
    expect(result.current.selectedThreadId).toBe('active')
    for (const mode of ['queue', 'interject'] as const) {
      await act(async () => { await result.current.sendMessage(input, mode, [], undefined, 'draft') })
      expect(mode === 'queue' ? appServer.addQueue : appServer.steerTurn).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: 'draft', input }))
      expect(result.current.selectedThreadId).toBe('active')
    }
  })

  it('rejects a delayed send to a closed or archived destination', async () => {
    const { result } = await draft()
    await act(async () => {
      await expect(result.current.sendMessage(input, 'queue', [], undefined, 'missing')).rejects.toThrow('目标会话已不可用')
    })
    await act(async () => { await result.current.setViewMode('archived') })
    await act(async () => {
      await expect(result.current.sendMessage(input, 'queue', [], undefined, 'archived')).rejects.toThrow('目标会话已不可用')
    })
    expect(appServer.startTurn).not.toHaveBeenCalled()
  })

  it.each([
    { approvalPolicy: 'never', approvalsReviewer: 'user', sandboxMode: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' } },
    { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandboxMode: 'workspace-write', sandboxPolicy: { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false } },
    { approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandboxMode: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess: false } },
  ])('preserves $sandboxMode permissions through a missing-rollout selection and draft replacement', async (permissions) => {
    const { result } = await draft()
    const listener = vi.mocked(runtime.listenEvents).mock.calls.at(-1)![0]
    act(() => {
      listener({ method: 'thread/settings/updated', params: {
        threadId: 'draft', threadSettings: { cwd: '/repo',
          model: 'chosen-model', effort: 'high', serviceTier: 'fast',
          approvalPolicy: permissions.approvalPolicy, approvalsReviewer: permissions.approvalsReviewer,
          sandboxPolicy: permissions.sandboxPolicy,
        },
      } })
      result.current.setThreadDraftContent('draft', true)
    })
    const settings = result.current.details.draft.threadSettings
    vi.mocked(appServer.resumeThread).mockResolvedValueOnce(resumeResponse('active'))
    await act(async () => { await result.current.selectThread('active') })
    vi.mocked(appServer.resumeThread).mockRejectedValueOnce(new Error('no rollout found for thread id draft'))
    await act(async () => { await result.current.selectThread('draft') })
    expect(result.current.currentDetail?.threadSettings).toEqual(settings)
    expect(result.current.currentDetail?.sandbox).toEqual(permissions.sandboxPolicy)

    vi.mocked(runtime.mapThreadWorkspaces).mockResolvedValueOnce({
      '/other': { root: '/other', checkoutRoot: '/other', name: 'other', branch: null, sha: null, createdAt: 1, lastOpenedAt: 1 },
    })
    await act(async () => { await result.current.changeThreadWorkspace('draft', '/other') })
    vi.mocked(appServer.startTurn).mockResolvedValueOnce(accepted)
    await act(async () => { await result.current.sendMessage(input, 'queue') })
    expect(appServer.startThread).toHaveBeenLastCalledWith(expect.objectContaining({
      cwd: '/other', model: 'chosen-model', serviceTier: 'fast',
      approvalPolicy: permissions.approvalPolicy, approvalsReviewer: permissions.approvalsReviewer,
      sandbox: permissions.sandboxMode,
    }))
    expect(appServer.updateThreadSettings).toHaveBeenCalledWith({ threadId: 'replacement', effort: 'high' })
    expect(appServer.startTurn).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'replacement', input }))
  })

  it('keeps the selected workspace after switching away and back before the first submission', async () => {
    const { result } = await draft()
    act(() => { result.current.setThreadDraftContent('draft', true) })
    vi.mocked(runtime.mapThreadWorkspaces).mockResolvedValueOnce({
      '/other': { root: '/other', checkoutRoot: '/other', name: 'other', branch: null, sha: null, createdAt: 1, lastOpenedAt: 1 },
    })
    await act(async () => { await result.current.changeThreadWorkspace('draft', '/other') })
    vi.mocked(appServer.resumeThread).mockResolvedValueOnce(resumeResponse('active'))
    await act(async () => { await result.current.selectThread('active') })
    // App Server returns the selected runtime cwd alongside the old creation cwd.
    vi.mocked(appServer.resumeThread).mockResolvedValueOnce({
      ...resumeResponse('draft'), cwd: '/other', runtimeWorkspaceRoots: ['/other'],
    })
    await act(async () => { await result.current.selectThread('draft') })
    expect(appServer.resumeThread).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: '/other' }))
    expect(result.current.currentThread?.cwd).toBe('/other')
    expect(result.current.details.draft.thread.cwd).toBe('/other')
    expect(runtime.mapThreadWorkspaces).toHaveBeenLastCalledWith(['/other'])

    vi.mocked(appServer.startTurn).mockResolvedValueOnce(accepted)
    await act(async () => { await result.current.sendMessage(input, 'queue') })
    expect(appServer.startThread).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: '/other' }))
    expect(appServer.deleteThread).toHaveBeenCalledWith('draft')
    expect(appServer.startTurn).toHaveBeenCalledWith(expect.objectContaining({
      threadId: 'replacement', cwd: '/other', runtimeWorkspaceRoots: ['/other'], input,
    }))
  })

  it('keeps display metadata out of start, queue and steer RPC inputs and associates each client id', async () => {
    const save = vi.spyOn(messageReferences, 'saveMessageReferences').mockResolvedValue(undefined)
    try {
      const { result } = await draft()
      const references = [{ kind: 'file' as const, start: 0, end: 4, path: '/repo/a.ts' }]
      const selectedInput = [{ type: 'text' as const, text: 'a.ts', text_elements: [] }]
      vi.mocked(appServer.startTurn).mockResolvedValueOnce(accepted)
      await act(async () => { await result.current.sendMessage(selectedInput, 'queue', references) })
      const start = vi.mocked(appServer.startTurn).mock.calls.at(-1)![0]
      expect(save).toHaveBeenCalledWith(start.clientUserMessageId, selectedInput, references)
      expect(start.input).toEqual(selectedInput)
      expect(start).not.toHaveProperty('references')
      for (const mode of ['queue', 'interject'] as const) {
        await act(async () => { await result.current.sendMessage(selectedInput, mode, references) })
        const rpc = mode === 'queue' ? appServer.addQueue : appServer.steerTurn
        const params = vi.mocked(rpc).mock.calls.at(-1)![0]
        expect(save).toHaveBeenLastCalledWith(params.clientUserMessageId, selectedInput, references)
        expect(params.input).toEqual(selectedInput)
        expect(params).not.toHaveProperty('references')
      }
    } finally { save.mockRestore() }
  })

  it.each([false, true])('closes a known empty draft instead of archiving it (missing rollout: %s)', async (missing) => {
    const { result } = await draft()
    const publish = vi.spyOn(notifications, 'showFeedback')
    if (missing) vi.mocked(appServer.deleteThread).mockRejectedValueOnce(new Error('no rollout found for thread id draft'))
    await act(async () => { await result.current.archiveThread('draft') })
    expect(appServer.deleteThread).toHaveBeenCalledWith('draft')
    expect(appServer.archiveThread).not.toHaveBeenCalled()
    expect(result.current.selectedThreadId).toBeNull()
    expect(result.current.details.draft).toBeUndefined()
    expect(result.current.threads.some((item) => item.id === 'draft')).toBe(false)
    await act(async () => { await result.current.refresh() })
    expect(result.current.threads.some((item) => item.id === 'draft')).toBe(false)
    expect(publish).not.toHaveBeenCalledWith(expect.objectContaining({ title: '已关闭空白会话' }))
    publish.mockRestore()
  })

  it('preserves a draft with unsent content when archiving or switching conversations', async () => {
    const { result } = await draft()
    const publish = vi.spyOn(notifications, 'showFeedback')
    act(() => { result.current.setThreadDraftContent('draft', true) })
    await act(async () => { await result.current.archiveThread('draft') })
    expect(result.current.selectedThreadId).toBe('draft')
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ level: 'warning', threadId: 'draft' }))
    vi.mocked(appServer.resumeThread).mockResolvedValueOnce(resumeResponse('active'))
    await act(async () => { await result.current.selectThread('active') })
    expect(result.current.details.draft).toBeDefined()
    expect(appServer.deleteThread).not.toHaveBeenCalled()
    expect(appServer.archiveThread).not.toHaveBeenCalled()
    publish.mockRestore()
  })

  it('keeps the empty draft available and reports real delete failures', async () => {
    const { result } = await draft()
    const publish = vi.spyOn(notifications, 'showFeedback')
    vi.mocked(appServer.deleteThread).mockRejectedValueOnce(new Error('connection offline'))
    await act(async () => { await result.current.archiveThread('draft') })
    expect(result.current.selectedThreadId).toBe('draft')
    expect(result.current.details.draft).toBeDefined()
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ level: 'error', details: expect.stringContaining('connection offline') }))
    // The failed close has not forgotten the local-draft identity.
    await act(async () => { await result.current.archiveThread('draft') })
    expect(appServer.deleteThread).toHaveBeenCalledTimes(2)
    expect(appServer.archiveThread).not.toHaveBeenCalled()
    publish.mockRestore()
  })

  it.each(['no rollout found for thread id draft', 'connection offline'])('handles automatic draft cleanup failure: %s', async (error) => {
    const { result } = await draft()
    const publish = vi.spyOn(notifications, 'showFeedback')
    vi.mocked(appServer.deleteThread).mockRejectedValueOnce(new Error(error))
    vi.mocked(appServer.resumeThread).mockResolvedValueOnce(resumeResponse('active'))
    await act(async () => { await result.current.selectThread('active') })
    expect(appServer.deleteThread).toHaveBeenCalledWith('draft')
    if (error.startsWith('no rollout')) {
      expect(publish).not.toHaveBeenCalledWith(expect.objectContaining({ title: '无法清理空白会话' }))
    } else {
      expect(publish).toHaveBeenCalledWith(expect.objectContaining({ title: '无法清理空白会话', details: expect.stringContaining(error) }))
    }
    publish.mockRestore()
  })

  it('does not treat an unknown thread with missing rollout as an empty draft', async () => {
    const { result } = await ready()
    const publish = vi.spyOn(notifications, 'showFeedback')
    vi.mocked(appServer.archiveThread).mockRejectedValueOnce(new Error('no rollout found for thread id active'))
    await act(async () => { await result.current.archiveThread('active') })
    expect(appServer.deleteThread).not.toHaveBeenCalled()
    expect(result.current.threads.some((item) => item.id === 'active')).toBe(true)
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ title: '无法归档会话', level: 'error' }))
    publish.mockRestore()
  })

  it('never deletes a draft that has received history from the server', async () => {
    const { result } = await draft()
    vi.mocked(appServer.resumeThread).mockResolvedValueOnce({ ...resumeResponse('draft'), initialTurnsPage: { data: [turn('history')], nextCursor: null } })
    await act(async () => { await result.current.selectThread('draft') })
    expect(result.current.details.draft.turns).toHaveLength(1)
    await act(async () => { await result.current.archiveThread('draft') })
    expect(appServer.archiveThread).toHaveBeenCalledWith('draft')
    expect(appServer.deleteThread).not.toHaveBeenCalled()
  })

  it.each([false, true])('keeps the first turn visible through stale lists and then loads server data (changed cwd: %s)', async (changeCwd) => {
    const { result } = await draft()
    if (changeCwd) {
      vi.mocked(runtime.mapThreadWorkspaces).mockResolvedValueOnce({
        '/other': { root: '/other', checkoutRoot: '/other', name: 'other', branch: null, sha: null, createdAt: 1, lastOpenedAt: 1 },
      })
      await act(async () => { await result.current.changeThreadWorkspace('draft', '/other') })
    }
    const id = changeCwd ? 'replacement' : 'draft'
    const oldList = deferred<ReturnType<typeof page>>()
    vi.mocked(appServer.listThreads).mockReturnValueOnce(oldList.promise)
    let oldRefresh!: Promise<void>
    act(() => { oldRefresh = result.current.refresh() })
    const turn = deferred<typeof accepted>()
    vi.mocked(appServer.startTurn).mockReturnValueOnce(turn.promise)
    let sending!: Promise<void>
    await act(async () => { sending = result.current.sendMessage(input, 'queue') })
    expect(appServer.startTurn).toHaveBeenCalledWith(expect.objectContaining({ threadId: id }))
    // This request starts while turn/start is still pending and legitimately
    // omits the new thread. Neither it nor the earlier request may hide it.
    await act(async () => { await result.current.refresh() })
    expect(result.current.currentThread?.id).toBe(id)
    expect(result.current.threads.some((item) => item.id === id)).toBe(true)

    const freshList = deferred<ReturnType<typeof page>>()
    vi.mocked(appServer.listThreads).mockReturnValueOnce(freshList.promise)
    const callsBeforeAcceptance = vi.mocked(appServer.listThreads).mock.calls.length
    await act(async () => { turn.resolve(accepted); await sending })
    expect(appServer.listThreads).toHaveBeenCalledTimes(callsBeforeAcceptance + 1)
    expect(result.current.currentThread?.id).toBe(id)
    const persisted = { ...thread(id), name: 'server title', cwd: changeCwd ? '/other' : '/repo' }
    await act(async () => { freshList.resolve({ data: [persisted], nextCursor: null }) })
    await act(async () => { oldList.resolve(page('active')); await oldRefresh })
    expect(result.current.currentThread).toMatchObject(persisted)
    expect(result.current.threads.map((item) => item.id)).toEqual([id])
    if (changeCwd) expect(appServer.deleteThread).toHaveBeenCalledWith('draft')
    expect(appServer.deleteThread).not.toHaveBeenCalledWith(id)

    // Once the server has acknowledged it, normal catalog filtering takes over.
    await act(async () => { await result.current.searchThreads('different title') })
    expect(result.current.threads.map((item) => item.id)).toEqual(['active'])
  })

  it('does not report a sent message as failed when the follow-up list query fails', async () => {
    const { result } = await draft()
    vi.mocked(appServer.startTurn).mockResolvedValueOnce(accepted)
    vi.mocked(appServer.listThreads).mockRejectedValueOnce(new Error('list offline'))
    await act(async () => { await result.current.sendMessage(input, 'queue') })
    expect(result.current.activeTurnId).toBe('turn-1')
    expect(result.current.currentThread?.id).toBe('draft')
    expect(notifications.snapshot().feedback?.details).toContain('list offline')
    expect(notifications.snapshot().feedback).toMatchObject({ level: 'warning', title: '消息已发送，但会话列表暂未更新。' })
    await act(async () => { await result.current.refresh() })
    expect(result.current.currentThread?.id).toBe('draft')
    const listener = vi.mocked(runtime.listenEvents).mock.calls.at(-1)![0]
    await act(async () => {
      listener({ method: 'thread/archived', params: { threadId: 'draft' } } as AppServerEvent)
      await result.current.refresh()
    })
    expect(result.current.threads.map((item) => item.id)).toEqual(['active'])
  })

  it('keeps a failed first submission available for retry after a list refresh', async () => {
    const { result } = await draft()
    vi.mocked(appServer.startTurn).mockRejectedValueOnce(new Error('send offline'))
    await act(async () => {
      await expect(result.current.sendMessage(input, 'queue')).rejects.toThrow('send offline')
    })
    await act(async () => { await result.current.refresh() })
    expect(result.current.currentThread?.id).toBe('draft')
    vi.mocked(appServer.startTurn).mockResolvedValueOnce(accepted)
    vi.mocked(appServer.listThreads).mockResolvedValueOnce(page('draft'))
    await act(async () => { await result.current.sendMessage(input, 'queue') })
    expect(result.current.currentThread?.id).toBe('draft')
    expect(result.current.activeTurnId).toBe('turn-1')
  })
})

it('checks the real Codex status before an assistant archive and surfaces provider failures', async () => {
  const { result } = await ready()
  vi.mocked(appServer.readThread).mockResolvedValueOnce({
    thread: { ...thread('active'), status: { type: 'active', activeFlags: [] } },
  })
  await act(async () => {
    await expect(result.current.archiveThread('active', true)).rejects.toThrow('会话正在运行')
  })
  expect(appServer.archiveThread).not.toHaveBeenCalled()

  vi.mocked(appServer.readThread).mockResolvedValue({ thread: thread('active') })
  vi.mocked(appServer.archiveThread).mockRejectedValueOnce(new Error('offline'))
  await act(async () => {
    await expect(result.current.archiveThread('active', true)).rejects.toThrow('offline')
  })
  expect(result.current.threads.map(item => item.id)).toContain('active')

  await act(async () => { await result.current.archiveThread('active', true) })
  expect(result.current.threads.map(item => item.id)).not.toContain('active')
})


it('starts the hidden assistant in YOLO and routes its follow-ups through the native queue and steer', async () => {
  const { result } = await ready()
  const id = 'assistant-private'
  const cwd = '/data/workspaces/assistant'
  vi.mocked(appServer.startThread).mockResolvedValueOnce({
    ...resumeResponse(id), thread: { ...thread(id), cwd, harnessAssistant: true },
  })
  vi.mocked(appServer.startTurn).mockResolvedValueOnce({ turn: { ...turn('assistant-turn'), status: 'inProgress' } })
  await act(async () => { await result.current.assistantThread.create('assistant instructions') })
  expect(appServer.startThread).toHaveBeenCalledWith(expect.objectContaining({
    cwd, developerInstructions: 'assistant instructions', approvalPolicy: 'never', sandbox: 'danger-full-access',
  }))
  expect(appServer.startThread).not.toHaveBeenCalledWith(expect.objectContaining({ ephemeral: true }))
  expect(result.current.threads.map(item => item.id)).not.toContain(id)
  expect(result.current.selectedThreadId).not.toBe(id)

  const input = [{ type: 'localImage' as const, path: '/fixture.png' }]
  await act(async () => { await result.current.assistantThread.send(id, input, 'interject') })
  expect(appServer.startTurn).toHaveBeenCalledWith(expect.objectContaining({ threadId: id, input, turnTrigger: 'harness-assistant' }))
  await act(async () => { await result.current.assistantThread.send(id, input, 'queue') })
  expect(appServer.addQueue).toHaveBeenCalledWith(expect.objectContaining({ threadId: id, input }))
  await act(async () => { await result.current.assistantThread.send(id, input, 'interject') })
  expect(appServer.steerTurn).toHaveBeenCalledWith(expect.objectContaining({ threadId: id, expectedTurnId: 'assistant-turn', input }))
})

it('never treats a historical session with temporarily empty detail as a new Radar draft', async () => {
  const { result } = await ready()
  const onEvent = vi.mocked(runtime.listenEvents).mock.calls.at(-1)![0]
  // Background settings notifications can create detail before history arrives.
  act(() => onEvent({ method: 'thread/settings/updated', params: {
    threadId: 'active', threadSettings: { cwd: '/repo', model: 'astra', effort: 'medium' },
  } }))
  const resumed = deferred<ReturnType<typeof resumeResponse>>()
  vi.mocked(appServer.resumeThread).mockReturnValueOnce(resumed.promise)
  let selection!: Promise<void>
  act(() => { selection = result.current.selectThread('active') })
  await waitFor(() => expect(result.current.selectedThreadId).toBe('active'))
  expect(result.current.currentDetail?.items).toEqual([])
  expect(result.current.isCurrentNewDraft).toBe(false)
  await act(async () => { resumed.resolve(resumeResponse('active')); await selection })
  expect(result.current.isCurrentNewDraft).toBe(false)
})
