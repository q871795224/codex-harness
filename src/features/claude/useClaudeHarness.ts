import type { QuestionEvent } from '../../core/questions/types'
import { claudeQuestionAnswer, CLAUDE_QUESTION_METHOD } from '../../core/claude/questions'
import { notifications } from '../../core/notifications/service'
import { errorDetails, type NotificationLevel } from '../../core/notifications/store'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { emptyThreadDetail, textInput, type ApprovalRequest, type QueuedSubmission, type Thread, type ThreadDetail, type Turn, type UserInput } from '../../core/domain/codex'
import { runtime } from '../../core/runtime/bridge'
import { approvalRequestFromEvent, reconcileClaudeApprovalSnapshot } from '../../core/claude/approvalState'
import type { ClaudeAdapterEvent, ClaudeContextUsage, ClaudeModel, ClaudeProviderSnapshot, ClaudeRuntimeStatus, ClaudeSessionActivity, ClaudeSessionRecord, ClaudeSessionSettings, ClaudeTransportEvent } from '../../core/claude/types'
import { DEFAULT_CLAUDE_SESSION_SETTINGS, findClaudeModel, isClaudeSessionWorking } from '../../core/claude/types'
import { initialClaudeSessionSettings } from './initialClaudeSessionSettings'
import { reduceClaudeEvent } from '../../core/claude/eventReducer'
import { hydrateClaudeHistory, mergeClaudeHistory } from '../../core/claude/history'
import { reduceThreadDetailEvent } from '../conversation/conversationEventReducer'
import type { TurnCompletedEvent } from '../../core/conversations/types'

const CLAUDE_MAX_TURNS = 65_536
const CLAUDE_SESSION_SETTINGS_KEY = 'claude.sessionSettings'
export const DEFAULT_CLAUDE_SESSION_TITLE = 'Claude 会话'

export function useClaudeHarness() {
  const [forkingTurnId, setForkingTurnId] = useState<string | null>(null)
  const forkingRef = useRef(false)
  const [status, setStatus] = useState<ClaudeRuntimeStatus | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [sessions, setSessions] = useState<ClaudeSessionRecord[]>([])
  const archivedViewRef = useRef(false)
  const sessionListRequestRef = useRef(0)
  const [details, setDetails] = useState<Record<string, ThreadDetail>>({})
  const [activeTurnIds, setActiveTurnIds] = useState<Record<string, string>>({})
  const [sessionActivities, setSessionActivities] = useState<Record<string, ClaudeSessionActivity>>({})
  const [approvals, setApprovals] = useState<Record<string, ApprovalRequest[]>>({})
  const [queues, setQueues] = useState<Record<string, QueuedSubmission[]>>({})
  const [models, setModels] = useState<ClaudeModel[]>([])
  const [sessionSettings, setSessionSettings] = useState<Record<string, ClaudeSessionSettings>>({})
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const sessionsRef = useRef<ClaudeSessionRecord[]>([])
  const draftSessionIdsRef = useRef(new Set<string>())
  const discardingDraftIdsRef = useRef(new Set<string>())
  const activeTurnIdsRef = useRef<Record<string, string>>({})
  const sessionActivitiesRef = useRef<Record<string, ClaudeSessionActivity>>({})
  const activitySeqRef = useRef<Record<string, number>>({})
  const activitySnapshotSeqRef = useRef(-1)
  const approvalsRef = useRef<Record<string, ApprovalRequest[]>>({})
  const queuesRef = useRef<Record<string, QueuedSubmission[]>>({})
  const settingsRef = useRef<Record<string, ClaudeSessionSettings>>({})
  const settingsLoadRef = useRef<Promise<void>>(Promise.resolve())
  const settingsWriteRef = useRef<Promise<void>>(Promise.resolve())
  const settingsErrorRef = useRef<unknown>(null)
  const questionListenersRef = useRef(new Set<(event: QuestionEvent) => void>())
  const onUserInputRequested = useCallback((listener: (event: QuestionEvent) => void) => {
    questionListenersRef.current.add(listener)
    return () => { questionListenersRef.current.delete(listener) }
  }, [])
  const messageAcceptedListenersRef = useRef(new Set<(threadId: string) => void>())
  const turnCompletedListenersRef = useRef(new Set<(event: TurnCompletedEvent) => void>())
  const manualStopRef = useRef(new Set<string>())
  const interjectRef = useRef(new Set<string>())
  const daemonInstanceIdRef = useRef<string | null>(null)
  const approvalEventSeqRef = useRef<Record<string, number>>({})
  const approvalResolvedSeqRef = useRef<Record<string, number>>({})
  const historyLoadedRef = useRef(new Set<string>())
  const historyLoadsRef = useRef(new Map<string, Promise<void>>())

  useEffect(() => { sessionsRef.current = sessions }, [sessions])
  useEffect(() => { activeTurnIdsRef.current = activeTurnIds }, [activeTurnIds])
  useEffect(() => { approvalsRef.current = approvals }, [approvals])
  useEffect(() => { queuesRef.current = queues }, [queues])

  useEffect(() => {
    settingsLoadRef.current = runtime.getAppState(CLAUDE_SESSION_SETTINGS_KEY).then((value) => {
      const parsed = parseSessionSettings(value)
      const next = { ...parsed, ...settingsRef.current }
      settingsRef.current = next
      setSessionSettings(next)
    }).catch(error => { settingsErrorRef.current = error })
  }, [])

  const notify = useCallback((message: string, kind: NotificationLevel = 'info', error?: unknown, context?: { threadId?: string; workspaceRoot?: string; silent?: boolean }) => {
    if (context?.silent) return
    const feedback = { id: crypto.randomUUID(), level: kind, title: message, threadId: context?.threadId,
      details: error === undefined ? undefined : errorDetails(error) }
    notifications.showFeedback(feedback)
    // Keep the existing desktop-pet error signal while excluding operation feedback from the center.
    if (kind === 'error') notifications.publish({ ...feedback, source: 'Claude', diagnostic: false, workspaceRoot: context?.workspaceRoot })
  }, [])

  const onMessageAccepted = useCallback((listener: (threadId: string) => void) => {
    messageAcceptedListenersRef.current.add(listener)
    return () => { messageAcceptedListenersRef.current.delete(listener) }
  }, [])

  const onTurnCompleted = useCallback((listener: (event: TurnCompletedEvent) => void) => {
    turnCompletedListenersRef.current.add(listener)
    return () => { turnCompletedListenersRef.current.delete(listener) }
  }, [])

  useEffect(() => {
    const cwd = sessions[0]?.cwd
    if (!status?.available || !cwd) return
    let disposed = false
    void runtime.listClaudeModels(cwd).then((result) => {
      if (!disposed) setModels(result.models)
    }).catch((error) => {
      if (!disposed) notify(`无法读取 Claude 模型列表`, 'error', error)
    })
    return () => { disposed = true }
  }, [notify, sessions[0]?.cwd, status?.available])

  const refresh = useCallback(async (archived = archivedViewRef.current) => {
    const requestId = ++sessionListRequestRef.current
    if (archived !== archivedViewRef.current) {
      archivedViewRef.current = archived
      sessionsRef.current = []
      setSessions([])
    }
    const records = await runtime.listClaudeSessions(archived)
    if (requestId !== sessionListRequestRef.current) return records
    const currentActivity = new Map(sessionsRef.current.map(session => [session.id, session.updatedAt]))
    const next = archived ? records : records.map(session => ({
      ...session,
      updatedAt: Math.max(session.updatedAt, currentActivity.get(session.id) ?? 0),
    }))
    sessionsRef.current = next
    setSessions(next)
    return next
  }, [])

  const settingsForSession = useCallback((sessionId: string | null): ClaudeSessionSettings => {
    if (!sessionId) return DEFAULT_CLAUDE_SESSION_SETTINGS
    return sessionSettings[sessionId] ?? DEFAULT_CLAUDE_SESSION_SETTINGS
  }, [sessionSettings])

  const saveSessionSettings = useCallback(async (sessionId: string, patch: Partial<ClaudeSessionSettings>) => {
    await settingsLoadRef.current
    if (settingsErrorRef.current) throw new Error('无法读取 Claude 会话模型设置，请重新加载后重试')
    const current = settingsRef.current
    const next = {
      ...current,
      [sessionId]: { ...DEFAULT_CLAUDE_SESSION_SETTINGS, ...(current[sessionId] ?? {}), ...patch },
    }
    settingsRef.current = next
    setSessionSettings(next)
    const saved = settingsWriteRef.current.catch(() => undefined).then(() => runtime.setAppState(CLAUDE_SESSION_SETTINGS_KEY, JSON.stringify(next)))
    settingsWriteRef.current = saved
    await saved
  }, [])

  const updateSessionSettings = useCallback((sessionId: string, patch: Partial<ClaudeSessionSettings>) => {
    const selected = findClaudeModel(models, patch.model)
    const selection = Object.hasOwn(patch, 'model') ? {
      model: selected?.resolvedModel ?? patch.model,
      modelOption: selected?.value ?? null,
      modelDisplayName: selected?.displayName ?? null,
    } : {}
    void saveSessionSettings(sessionId, { ...patch, ...selection })
      .catch(error => notify('无法保存 Claude 会话设置', 'error', error))
  }, [models, notify, saveSessionSettings])

  const refreshContext = useCallback(async (sessionId: string) => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!session || !session.providerSessionId) return
    try {
      const context = await runtime.readClaudeContext(sessionId, session.cwd, session.providerSessionId)
      if (!context) return
      setDetails((current) => {
        const detail = current[sessionId]
        if (!detail) return current
        const tokenUsage = detail.tokenUsage ?? {
          total: emptyTokenBreakdown(),
          last: emptyTokenBreakdown(),
          modelContextWindow: context.rawMaxTokens || context.maxTokens || null,
        }
        return {
          ...current,
          [sessionId]: {
            ...detail,
            tokenUsage: {
              ...tokenUsage,
              modelContextWindow: context.rawMaxTokens || context.maxTokens || tokenUsage.modelContextWindow,
              contextTokens: context.totalTokens,
            },
          },
        }
      })
    } catch {
      // The usage event already provides a safe fallback for the context ring.
    }
  }, [])

  const loadSessionHistory = useCallback(async (sessionId: string) => {
    if (historyLoadedRef.current.has(sessionId)) return
    const pending = historyLoadsRef.current.get(sessionId)
    if (pending) return pending

    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!session) return
    if (!session.providerSessionId) {
      historyLoadedRef.current.add(sessionId)
      return
    }

    const request = (async () => {
      try {
        const history = await runtime.readClaudeHistory(sessionId, session.cwd, session.providerSessionId!)
        const hydrated = hydrateClaudeHistory(history.messages)
        setDetails((current) => {
          const latestSession = sessionsRef.current.find((candidate) => candidate.id === sessionId)
          if (!latestSession) return current
          const detail = current[sessionId] ?? emptyThreadDetail(sessionThread(latestSession))
          return { ...current, [sessionId]: mergeClaudeHistory(detail, hydrated) }
        })
        historyLoadedRef.current.add(sessionId)
      } catch (error) {
        notify(`无法读取 Claude 历史会话`, 'error', error)
      } finally {
        historyLoadsRef.current.delete(sessionId)
      }
    })()
    historyLoadsRef.current.set(sessionId, request)
    return request
  }, [notify])

  const persistProviderSession = useCallback(async (sessionId: string, providerSessionId: string) => {
    const current = sessionsRef.current.find((session) => session.id === sessionId)
    if (!current || current.providerSessionId === providerSessionId) return
    historyLoadedRef.current.delete(sessionId)
    // The native host also saves provider identities for background continuations.
    const saved = current.harnessRelay ? { ...current, providerSessionId } : await runtime.upsertClaudeSession({
      id: current.id,
      providerSessionId,
      cwd: current.cwd,
      title: current.title,
    })
    setSessions((sessions) => {
      const next = sessions.map((session) => session.id === saved.id
        ? { ...saved, updatedAt: Math.max(saved.updatedAt, session.updatedAt) }
        : session)
      sessionsRef.current = next
      return next
    })
  }, [])

  const beginTurn = useCallback(async (sessionId: string, input: UserInput[], turnId = `claude-turn:${crypto.randomUUID()}`) => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!session || input.length === 0) return
    if (session.archived) throw new Error('来源会话已归档，草稿已保留')
    if (activeTurnIdsRef.current[sessionId]) throw new Error('Claude 会话当前正在运行')
    await settingsLoadRef.current
    if (settingsErrorRef.current) throw new Error('无法读取 Claude 会话模型设置，请重新加载后重试')
    await settingsWriteRef.current
    const settings = settingsRef.current[sessionId] ?? DEFAULT_CLAUDE_SESSION_SETTINGS
    if (!settings.model || settings.model === 'default') throw new Error('该 Claude 会话未保存固定模型，请先选择模型后继续')
    // Keep the stored request ID even when discovery is unavailable or changes order.
    const model = settings.model
    const effort = settings.effort
    await loadSessionHistory(sessionId)
    const latestSession = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!latestSession || latestSession.archived) throw new Error('来源会话已不可用，草稿已保留')
    if (activeTurnIdsRef.current[sessionId]) throw new Error('Claude 会话当前正在运行')
    const userItemId = `${turnId}:user`
    const startedAt = Date.now()
    const newTurn: Turn = {
      id: turnId,
      items: [],
      status: 'inProgress',
      error: null,
      startedAt,
      completedAt: null,
      durationMs: null,
    }
    const nextActive = { ...activeTurnIdsRef.current, [sessionId]: turnId }
    activeTurnIdsRef.current = nextActive
    setActiveTurnIds(nextActive)
    setBusy((current) => ({ ...current, composer: true }))
    setDetails((current) => {
      const base = current[sessionId] ?? emptyThreadDetail(sessionThread(latestSession))
      const withTurn = reduceThreadDetailEvent(base, { type: 'turnStarted', turn: newTurn })
      const withUser = reduceThreadDetailEvent(withTurn, {
        type: 'itemUpserted',
        turnId,
        item: { id: userItemId, type: 'userMessage', content: input },
      })
      return { ...current, [sessionId]: { ...withUser, activeTurnId: turnId } }
    })
    try {
      const receipt = await runtime.startClaudeTurn({
        sessionId,
        providerSessionId: latestSession.providerSessionId,
        turnId,
        cwd: latestSession.cwd,
        input,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        permissionMode: settings.permissionMode,
        maxTurns: CLAUDE_MAX_TURNS,
      })
      if (receipt?.accepted === false) throw new Error('Claude 未接受本次发送，请重试')
      return { turnId, providerMessageId: receipt?.providerMessageId, cwd: latestSession.cwd }
    } catch (error) {
      setDetails((current) => {
        const detail = current[sessionId]
        if (!detail) return current
        return {
          ...current,
          [sessionId]: reduceClaudeEvent(detail, {
            method: 'turn/failed',
            params: { sessionId, turnId, message: messageOf(error) },
          }),
        }
      })
      const next = { ...activeTurnIdsRef.current }
      if (next[sessionId] === turnId) delete next[sessionId]
      activeTurnIdsRef.current = next
      setActiveTurnIds(next)
      notify(`无法发送 Claude 消息`, 'error', error)
      throw error
    } finally {
      setBusy((current) => ({ ...current, composer: false }))
    }
  }, [loadSessionHistory, notify])

  const drainQueue = useCallback(async (sessionId: string) => {
    if (activeTurnIdsRef.current[sessionId]) return
    if (manualStopRef.current.delete(sessionId)) return
    const queue = queuesRef.current[sessionId] ?? []
    const next = queue[0]
    if (!next) {
      interjectRef.current.delete(sessionId)
      return
    }
    const remaining = queue.slice(1)
    queuesRef.current = { ...queuesRef.current, [sessionId]: remaining }
    setQueues(queuesRef.current)
    interjectRef.current.delete(sessionId)
    await beginTurn(sessionId, next.input)
  }, [beginTurn])

  const keepDraftSession = useCallback((sessionId: string) => {
    draftSessionIdsRef.current.delete(sessionId)
  }, [])

  const sendMessage = useCallback(async (sessionId: string, input: UserInput[], mode: 'interject' | 'queue') => {
    if (input.length === 0) return
    keepDraftSession(sessionId)
    if (!activeTurnIdsRef.current[sessionId]) {
      const accepted = await beginTurn(sessionId, input)
      for (const listener of messageAcceptedListenersRef.current) listener(sessionId)
      return accepted
    }
    const queued: QueuedSubmission = {
      id: `claude-queue:${crypto.randomUUID()}`,
      input,
      clientUserMessageId: crypto.randomUUID(),
    }
    const nextQueue = [...(queuesRef.current[sessionId] ?? []), queued]
    queuesRef.current = { ...queuesRef.current, [sessionId]: nextQueue }
    setQueues(queuesRef.current)
    for (const listener of messageAcceptedListenersRef.current) listener(sessionId)
    if (mode === 'interject' && !interjectRef.current.has(sessionId)) {
      interjectRef.current.add(sessionId)
      try {
        await runtime.interruptClaudeTurn(sessionId)
      } catch (error) {
        interjectRef.current.delete(sessionId)
        notify(`无法插话 Claude turn`, 'error', error)
      }
    }
  }, [beginTurn, keepDraftSession, notify])

  const editQueue = useCallback((sessionId: string, queueId: string, text: string) => {
    const value = text.trim()
    if (!value) return
    const nextQueue = (queuesRef.current[sessionId] ?? []).map((item) => item.id === queueId
      ? { ...item, input: [textInput(value)] }
      : item)
    queuesRef.current = { ...queuesRef.current, [sessionId]: nextQueue }
    setQueues(queuesRef.current)
  }, [])

  const removeQueue = useCallback((sessionId: string, queueId: string) => {
    const nextQueue = (queuesRef.current[sessionId] ?? []).filter((item) => item.id !== queueId)
    queuesRef.current = { ...queuesRef.current, [sessionId]: nextQueue }
    setQueues(queuesRef.current)
  }, [])

  const promoteQueue = useCallback(async (sessionId: string, item: QueuedSubmission) => {
    const queue = queuesRef.current[sessionId] ?? []
    const promoted = queue.find((candidate) => candidate.id === item.id)
    if (!promoted) return
    const nextQueue = [promoted, ...queue.filter((candidate) => candidate.id !== item.id)]
    queuesRef.current = { ...queuesRef.current, [sessionId]: nextQueue }
    setQueues(queuesRef.current)
    if (activeTurnIdsRef.current[sessionId] && !interjectRef.current.has(sessionId)) {
      interjectRef.current.add(sessionId)
      try {
        await runtime.interruptClaudeTurn(sessionId)
      } catch (error) {
        interjectRef.current.delete(sessionId)
        notify(`无法插话 Claude turn`, 'error', error)
      }
    } else {
      await drainQueue(sessionId)
    }
  }, [drainQueue, notify])

  const startQueue = useCallback((sessionId: string) => drainQueue(sessionId), [drainQueue])

  const replaceApprovals = useCallback((next: Record<string, ApprovalRequest[]>) => {
    approvalsRef.current = next
    setApprovals(next)
  }, [])

  const removeApproval = useCallback((sessionId: string, requestId: string) => {
    const next = {
      ...approvalsRef.current,
      [sessionId]: (approvalsRef.current[sessionId] ?? []).filter((item) => String(item.id) !== requestId),
    }
    delete approvalEventSeqRef.current[requestId]
    replaceApprovals(next)
  }, [replaceApprovals])

  const applyProviderSnapshot = useCallback((provider: ClaudeProviderSnapshot) => {
    const previousDaemonInstanceId = daemonInstanceIdRef.current
    const nextDaemonInstanceId = typeof provider.daemonInstanceId === 'string' ? provider.daemonInstanceId : null
    const daemonChanged = previousDaemonInstanceId !== null
      && nextDaemonInstanceId !== null
      && previousDaemonInstanceId !== nextDaemonInstanceId
    daemonInstanceIdRef.current = nextDaemonInstanceId

    const active = Array.isArray(provider.activeTurns)
      ? Object.fromEntries(provider.activeTurns
        .filter((turn) => typeof turn?.sessionId === 'string' && typeof turn?.turnId === 'string')
        .map((turn) => [turn.sessionId, turn.turnId]))
      : {}
    activeTurnIdsRef.current = active
    setActiveTurnIds(active)

    const snapshotSeq = Number.isSafeInteger(provider.snapshotSeq)
      ? provider.snapshotSeq
      : Number.isSafeInteger(provider.latestEventSeq) ? provider.latestEventSeq : null
    const activities = Object.fromEntries((provider.sessionActivities ?? []).map(activity => [activity.sessionId, activity]))
    const nextActivitySeq: Record<string, number> = {}
    for (const sessionId of Object.keys(activities)) {
      if (snapshotSeq !== null) nextActivitySeq[sessionId] = snapshotSeq
    }
    if (!daemonChanged && snapshotSeq !== null) {
      for (const [sessionId, activity] of Object.entries(sessionActivitiesRef.current)) {
        if ((activitySeqRef.current[sessionId] ?? -1) > snapshotSeq) {
          activities[sessionId] = activity
          nextActivitySeq[sessionId] = activitySeqRef.current[sessionId]
        }
      }
    }
    activitySeqRef.current = nextActivitySeq
    activitySnapshotSeqRef.current = snapshotSeq ?? -1
    sessionActivitiesRef.current = activities
    setSessionActivities(activities)

    if (!Array.isArray(provider.pendingApprovals)) return
    const sequenceState = daemonChanged
      ? { eventSeqById: {}, resolvedSeqById: {} }
      : { eventSeqById: approvalEventSeqRef.current, resolvedSeqById: approvalResolvedSeqRef.current }
    const result = reconcileClaudeApprovalSnapshot(
      approvalsRef.current,
      provider.pendingApprovals,
      snapshotSeq,
      sequenceState.eventSeqById,
      sequenceState.resolvedSeqById,
      !daemonChanged,
    )
    approvalEventSeqRef.current = result.eventSeqById
    approvalResolvedSeqRef.current = result.resolvedSeqById
    replaceApprovals(result.approvals)
  }, [replaceApprovals])

  const handleEvent = useCallback((event: ClaudeAdapterEvent) => {
    const params = event.params ?? {}
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : null
    if (!sessionId) return
    if (event.method === 'session/activity') {
      if (event.replayed) return // Reconnect uses the authoritative runtime snapshot.
      const seq = eventSequence(event)
      if (seq !== null && seq <= Math.max(activitySnapshotSeqRef.current, activitySeqRef.current[sessionId] ?? -1)) return
      if (params.state !== 'idle' && params.state !== 'running' && params.state !== 'requires_action') return
      if (typeof params.backgroundTaskCount !== 'number' || !Number.isSafeInteger(params.backgroundTaskCount) || params.backgroundTaskCount < 0) return
      const activity: ClaudeSessionActivity = { sessionId, state: params.state, backgroundTaskCount: params.backgroundTaskCount }
      if (seq !== null) activitySeqRef.current[sessionId] = seq
      sessionActivitiesRef.current = { ...sessionActivitiesRef.current, [sessionId]: activity }
      setSessionActivities(sessionActivitiesRef.current)
      return
    }
    if (event.method === 'session/started' && typeof params.providerSessionId === 'string') {
      void persistProviderSession(sessionId, params.providerSessionId).catch((error) => notify('操作未完成，请查看详情后重试。', 'error', error))
      return
    }
    if ((event.method === 'approval/resolved' || event.method === 'approval/expired') && typeof params.requestId === 'string') {
      if (event.replayed) return
      const requestId = params.requestId
      const eventSeq = eventSequence(event)
      if (eventSeq !== null) approvalResolvedSeqRef.current[requestId] = eventSeq
      removeApproval(sessionId, requestId)
      return
    }
    if (event.method === 'approval/requested') {
      if (event.replayed) return
      const request = approvalRequestFromEvent(event)
      if (!request) return
      const requestId = String(request.id)
      const eventSeq = eventSequence(event)
      if (eventSeq !== null) approvalEventSeqRef.current[requestId] = eventSeq
      delete approvalResolvedSeqRef.current[requestId]
      const next = {
        ...approvalsRef.current,
        [sessionId]: [...(approvalsRef.current[sessionId] ?? []).filter((item) => String(item.id) !== requestId), request],
      }
      replaceApprovals(next)
      if (request.method === CLAUDE_QUESTION_METHOD) {
        const title = sessionsRef.current.find(session => session.id === sessionId)?.title ?? 'Claude 会话'
        for (const listener of questionListenersRef.current) listener({ request, title })
      }
      return
    }
    setDetails((current) => {
      const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
      const detail = current[sessionId] ?? (session ? emptyThreadDetail(sessionThread(session)) : null)
      if (!detail) return current
      return { ...current, [sessionId]: reduceClaudeEvent(detail, event) }
    })
    const turnStarted = event.method === 'turn/started' && typeof params.turnId === 'string'
    const turnEnded = event.method === 'turn/completed' || event.method === 'turn/failed' || event.method === 'turn/interrupted'
    if (!event.replayed && (turnStarted || turnEnded) && !archivedViewRef.current) {
      const updatedAt = typeof params.updatedAt === 'number' ? params.updatedAt : Date.now()
      setSessions((current) => {
        const next = current.map((session) => session.id === sessionId && session.updatedAt < updatedAt
          ? { ...session, updatedAt }
          : session)
        sessionsRef.current = next
        return next
      })
    }
    if (!event.replayed && turnStarted) {
      setActiveTurnIds((current) => {
        const next = { ...current, [sessionId]: params.turnId as string }
        activeTurnIdsRef.current = next
        return next
      })
    }
    if (!event.replayed && turnEnded) {
      const eventSeq = eventSequence(event)
      for (const request of approvalsRef.current[sessionId] ?? []) {
        const requestId = String(request.id)
        if (eventSeq !== null) approvalResolvedSeqRef.current[requestId] = eventSeq
        delete approvalEventSeqRef.current[requestId]
      }
      // Queue draining runs immediately below; React may defer a state updater.
      // Release the ref first so interjected input can start in the same event.
      const nextActive = { ...activeTurnIdsRef.current }
      delete nextActive[sessionId]
      activeTurnIdsRef.current = nextActive
      setActiveTurnIds(nextActive)
      replaceApprovals({ ...approvalsRef.current, [sessionId]: [] })
      if (event.method === 'turn/failed') {
        const session = sessionsRef.current.find(candidate => candidate.id === sessionId)
        notifications.publish({
          id: `failure:${sessionId}`, source: 'Claude', diagnostic: true, level: 'error', state: 'done',
          title: session?.title ?? 'Claude 执行失败', threadId: sessionId, workspaceRoot: session?.cwd,
          eventKey: typeof params.turnId === 'string' ? params.turnId : undefined,
          message: '这一轮执行失败，可打开原会话查看。',
          details: typeof params.message === 'string' ? params.message : undefined,
        })
      }
      if (event.method === 'turn/completed') {
        const providerSessionId = typeof params.providerSessionId === 'string' ? params.providerSessionId : null
        if (providerSessionId) {
          void persistProviderSession(sessionId, providerSessionId)
            .then(() => refreshContext(sessionId))
            .catch(() => undefined)
        } else {
          void refreshContext(sessionId)
        }
        const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
        if (session) {
          const completedEvent: TurnCompletedEvent = {
            threadId: sessionId,
            turnId: typeof params.turnId === 'string' ? params.turnId : '',
            title: session.title,
            status: 'completed',
            ...(session.harnessRelay && params.relayDispatchOnly === true ? { relayDispatchOnly: true } : {}),
          }
          for (const listener of turnCompletedListenersRef.current) listener(completedEvent)
        }
      }
      void drainQueue(sessionId).catch((error) => notify(`无法继续 Claude 排队消息`, 'error', error))
    }
  }, [drainQueue, notify, persistProviderSession, refreshContext, removeApproval, replaceApprovals])

  useEffect(() => {
    let disposed = false
    let unlistenEvents: (() => void) | undefined
    let unlistenTransport: (() => void) | undefined
    let reconnectTimer: number | undefined
    const handleTransport = (event: ClaudeTransportEvent) => {
      if (event.kind === 'connected') {
        setStatus((current) => current ? { ...current, managed: event.managed ?? current.managed, running: true, error: null } : current)
        return
      }
      setStatus((current) => current ? { ...current, running: false } : current)
      sessionActivitiesRef.current = {}
      activitySeqRef.current = {}
      activitySnapshotSeqRef.current = -1
      setSessionActivities({})
      const interrupted = activeTurnIdsRef.current
      if (Object.keys(interrupted).length > 0) {
        setDetails((current) => {
          const next = { ...current }
          for (const [sessionId, turnId] of Object.entries(interrupted)) {
            const detail = next[sessionId]
            if (!detail) continue
            next[sessionId] = reduceClaudeEvent(detail, {
              method: 'turn/failed',
              params: { sessionId, turnId, message: 'Claude Provider 异常退出，当前 turn 无法恢复。' },
            })
          }
          return next
        })
        activeTurnIdsRef.current = {}
        setActiveTurnIds({})
        setApprovals({})
        notify('Claude Provider 已重启；中断的 turn 需要重新发送。', 'error')
      }
      reconnectTimer = window.setTimeout(() => {
        void runtime.claudeRequest<ClaudeProviderSnapshot>('runtime/status')
          .then((provider) => {
            if (!disposed) applyProviderSnapshot(provider)
            return runtime.claudeRuntimeStatus()
          })
          .then((nextStatus) => { if (!disposed) setStatus(nextStatus) })
          .catch(() => undefined)
      }, 400)
    }
    void (async () => {
      try {
        const [disposeEvents, disposeTransport] = await Promise.all([
          runtime.listenClaudeEvents(handleEvent),
          runtime.listenClaudeTransport(handleTransport),
        ])
        if (disposed) {
          disposeEvents()
          disposeTransport()
          return
        }
        unlistenEvents = disposeEvents
        unlistenTransport = disposeTransport
        const [nextStatus, nextSessions] = await Promise.all([
          runtime.claudeRuntimeStatus(),
          refresh(),
        ])
        if (disposed) return
        setStatus(nextStatus)
        setDetails((current) => {
          const next = { ...current }
          for (const session of nextSessions) {
            next[session.id] ??= emptyThreadDetail(sessionThread(session))
          }
          return next
        })
        if (nextStatus.available) {
          const provider = await runtime.claudeRequest<ClaudeProviderSnapshot>('runtime/status')
          if (!disposed) applyProviderSnapshot(provider)
          const connectedStatus = await runtime.claudeRuntimeStatus()
          if (!disposed) setStatus(connectedStatus)
        }
      } catch (error) {
        if (!disposed) setStatus(unavailableStatus(messageOf(error)))
      } finally {
        if (!disposed) setLoaded(true)
      }
    })()
    return () => {
      disposed = true
      ++sessionListRequestRef.current
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer)
      unlistenEvents?.()
      unlistenTransport?.()
    }
  }, [applyProviderSnapshot, handleEvent, refresh])

  const threads = useMemo(
    () => sessions.map((session) => sessionThread(session, Boolean(activeTurnIds[session.id]) || isClaudeSessionWorking(sessionActivities[session.id]))),
    [activeTurnIds, sessionActivities, sessions],
  )

  const selectSession = useCallback((sessionId: string) => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!session) return
    setDetails((current) => current[sessionId]
      ? current
      : { ...current, [sessionId]: emptyThreadDetail(sessionThread(session)) })
    void loadSessionHistory(sessionId)
  }, [loadSessionHistory])

  const isEmptyDraftCandidate = useCallback((sessionId: string) => (
    draftSessionIdsRef.current.has(sessionId)
      && sessionsRef.current.some(session => session.id === sessionId && !session.providerSessionId && !session.archived)
  ), [])

  const isDiscardingDraft = useCallback((sessionId: string) => discardingDraftIdsRef.current.has(sessionId), [])

  const discardEmptyDraft = useCallback(async (sessionId: string) => {
    if (!isEmptyDraftCandidate(sessionId) || isDiscardingDraft(sessionId)) return
    discardingDraftIdsRef.current.add(sessionId)
    try {
      if (!await runtime.discardClaudeSessionDraft(sessionId)) return
      keepDraftSession(sessionId)
      historyLoadedRef.current.delete(sessionId)
      // Invalidate any list request whose snapshot predates the deletion.
      ++sessionListRequestRef.current
      const next = sessionsRef.current.filter(session => session.id !== sessionId)
      sessionsRef.current = next
      setSessions(next)
      setDetails(current => {
        const next = { ...current }
        delete next[sessionId]
        return next
      })
      const settings = { ...settingsRef.current }
      delete settings[sessionId]
      settingsRef.current = settings
      setSessionSettings(settings)
      await refresh()
    } catch (error) {
      notify('无法清理 Claude 空白会话', 'error', error, { threadId: sessionId })
    } finally {
      discardingDraftIdsRef.current.delete(sessionId)
    }
  }, [isDiscardingDraft, isEmptyDraftCandidate, keepDraftSession, notify, refresh])

  const createSession = useCallback(async (cwd: string, relay = false, overrides?: Partial<ClaudeSessionSettings>) => {
    setBusy((current) => ({ ...current, createThread: true }))
    try {
      const runtimeStatus = await runtime.claudeRuntimeStatus()
      setStatus(runtimeStatus)
      if (!runtimeStatus.available) throw new Error(runtimeStatus.error ?? 'Claude runtime 不可用')
      const initial = { ...await initialClaudeSessionSettings(), ...overrides }
      // Snapshot the SDK's default/alias into a concrete request ID once, before
      // creating the session. Global defaults and catalog order cannot alter it later.
      const catalog = await runtime.listClaudeModels(cwd)
      const selected = initial.model ? findClaudeModel(catalog.models, initial.model)
        : catalog.models.find(model => model.value === 'default')
      const model = selected?.resolvedModel ?? initial.model
      if (!model || model === 'default') throw new Error('无法确定 Claude 默认模型，请先在设置中选择模型')
      const session = await runtime.upsertClaudeSession({
        id: `claude:${crypto.randomUUID()}`,
        providerSessionId: null,
        cwd,
        title: DEFAULT_CLAUDE_SESSION_TITLE,
        ...(relay ? { relay: true } : {}),
      })
      setSessions((current) => {
        const next = [session, ...current.filter((candidate) => candidate.id !== session.id)]
        sessionsRef.current = next
        return next
      })
      setDetails((current) => ({ ...current, [session.id]: emptyThreadDetail(sessionThread(session)) }))
      await saveSessionSettings(session.id, { ...initial, model,
        modelOption: selected?.value ?? null, modelDisplayName: selected?.displayName ?? null })
      draftSessionIdsRef.current.add(session.id)
      return session.id
    } finally {
      setBusy((current) => ({ ...current, createThread: false }))
    }
  }, [saveSessionSettings])

  const forkSession = useCallback(async (sessionId: string, turnId: string) => {
    if (forkingRef.current) return
    forkingRef.current = true
    setForkingTurnId(turnId)
    let createdId: string | undefined
    try {
      const source = sessionsRef.current.find(session => session.id === sessionId)
      if (!source?.providerSessionId || source.harnessRelay) throw new Error('此会话暂不能创建分支')
      if (activeTurnIdsRef.current[sessionId] || isClaudeSessionWorking(sessionActivitiesRef.current[sessionId])) throw new Error('请等待当前会话及后台任务结束')
      const boundary = details[sessionId]?.items.filter(entry => entry.turnId === turnId && entry.item.type === 'agentMessage').at(-1)?.item
      const messageId = boundary?.providerLastMessageId ?? boundary?.providerMessageId
      if (typeof messageId !== 'string' || !messageId) throw new Error('此轮缺少原生消息边界，请重新加载会话')
      await settingsLoadRef.current
      if (settingsErrorRef.current) throw new Error('无法读取来源会话设置')
      const settings = { ...DEFAULT_CLAUDE_SESSION_SETTINGS, ...settingsRef.current[sessionId] }
      const binding = await runtime.projectDocThreadBinding(sessionId)
      const fork = await runtime.forkClaudeHistory(sessionId, source.cwd, source.providerSessionId, messageId)
      if (!fork.sessionId) throw new Error('Claude 未返回分支 ID')
      const saved = await runtime.upsertClaudeSession({ id: `claude:${fork.sessionId}`, providerSessionId: fork.sessionId, cwd: source.cwd, title: `${source.title} (fork)` })
      const child = { ...saved, forkedFromId: sessionId }
      createdId = child.id
      setSessions(current => { const next = [child, ...current.filter(session => session.id !== child.id)]; sessionsRef.current = next; return next })
      await saveSessionSettings(child.id, settings)
      await runtime.setAppState(`claude.forkSource:${child.id}`, sessionId)
      if (binding) await runtime.projectDocBindThread(child.id, binding.projectId)
      selectSession(child.id)
      notify('已创建分支会话，代码文件仍共用来源工作目录。')
      return child.id
    } catch (error) { notify(createdId ? '分支已创建，但设置或项目继承未完成；请检查新会话。' : '无法创建 Claude 会话分支', 'error', error); throw error }
    finally { forkingRef.current = false; setForkingTurnId(null) }
  }, [details, notify, saveSessionSettings, selectSession])

  const stopTurn = useCallback(async (sessionId: string, propagateError = false) => {
    if (!activeTurnIdsRef.current[sessionId] && !isClaudeSessionWorking(sessionActivitiesRef.current[sessionId])) return
    if (activeTurnIdsRef.current[sessionId]) manualStopRef.current.add(sessionId)
    setBusy((current) => ({ ...current, stop: true }))
    try {
      await runtime.stopClaudeSession(sessionId)
    } catch (error) {
      manualStopRef.current.delete(sessionId)
      notify(`无法停止 Claude turn`, 'error', error)
      if (propagateError) throw error
    } finally {
      setBusy((current) => ({ ...current, stop: false }))
    }
  }, [notify])

  const answerApproval = useCallback(async (request: ApprovalRequest, decision: unknown, propagateError = false) => {
    const allow = decision === 'accept' || decision === 'approved' || decision === 'acceptForSession'
    const input = request.params.input && typeof request.params.input === 'object'
      ? request.params.input as Record<string, unknown>
      : undefined
    try {
      const question = request.method === CLAUDE_QUESTION_METHOD ? claudeQuestionAnswer(request, decision) : null
      const result = await runtime.answerClaudeApproval(String(request.id), question ? question.allow : allow, question ? question.input : input)
      if (typeof result?.resolvedSeq === 'number' && Number.isSafeInteger(result.resolvedSeq)) {
        approvalResolvedSeqRef.current[String(request.id)] = result.resolvedSeq
      }
      removeApproval(request.threadId, String(request.id))
    } catch (error) {
      notify(request.method === CLAUDE_QUESTION_METHOD ? '无法提交 Claude 回答' : '无法提交 Claude 审批', 'error', error)
      if (propagateError || request.method === CLAUDE_QUESTION_METHOD) throw error
    }
  }, [notify, removeApproval])

  const renameSession = useCallback(async (sessionId: string, title: string) => {
    keepDraftSession(sessionId)
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!session) return
    const saved = await runtime.upsertClaudeSession({
      id: session.id,
      providerSessionId: session.providerSessionId,
      cwd: session.cwd,
      title: title.trim() || DEFAULT_CLAUDE_SESSION_TITLE,
    })
    setSessions((current) => {
      const next = current.map((candidate) => candidate.id === saved.id ? saved : candidate)
      sessionsRef.current = next
      return next
    })
  }, [keepDraftSession])

  const applyGeneratedTitle = useCallback(async (sessionId: string, title: string) => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!session || session.title !== DEFAULT_CLAUDE_SESSION_TITLE || !title.trim()) return
    const saved = await runtime.upsertClaudeSession({
      id: session.id,
      providerSessionId: session.providerSessionId,
      cwd: session.cwd,
      title: title.trim(),
    })
    setSessions((current) => {
      const latest = current.find((candidate) => candidate.id === sessionId)
      if (!latest || latest.title !== DEFAULT_CLAUDE_SESSION_TITLE) return current
      const next = current.map((candidate) => candidate.id === saved.id ? saved : candidate)
      sessionsRef.current = next
      return next
    })
  }, [])

  const setSessionCwd = useCallback(async (sessionId: string, cwd: string, unstartedOnly = false) => {
    const session = sessionsRef.current.find(candidate => candidate.id === sessionId)
    if (!session || session.archived || session.harnessRelay || !cwd) throw new Error('会话不能切换工作目录')
    if (activeTurnIdsRef.current[sessionId] || isClaudeSessionWorking(sessionActivitiesRef.current[sessionId])) throw new Error('请等待当前会话及后台任务结束')
    if (unstartedOnly && session.providerSessionId) throw new Error('会话已经开始，不能自动重选目录')
    const saved = await runtime.upsertClaudeSession({ id: session.id, providerSessionId: session.providerSessionId, cwd, title: session.title })
    const next = sessionsRef.current.map(candidate => candidate.id === saved.id ? { ...candidate, ...saved } : candidate)
    sessionsRef.current = next
    setSessions(next)
    setDetails(current => current[sessionId] ? { ...current, [sessionId]: { ...current[sessionId], thread: { ...current[sessionId].thread, cwd } } } : current)
  }, [])
  const changeSessionWorkspace = useCallback(async (sessionId: string, workspaceRoot: string) => {
    const mapped = await runtime.mapThreadWorkspaces([workspaceRoot])
    const workspace = mapped[workspaceRoot]
    if (!workspace) throw new Error('所选目录不是可用的 Git checkout')
    await setSessionCwd(sessionId, workspace.checkoutRoot)
  }, [setSessionCwd])

  const setArchived = useCallback(async (sessionId: string, archived: boolean) => {
    await runtime.setClaudeSessionArchived(sessionId, archived)
    setSessions((current) => {
      const next = current.filter((session) => session.id !== sessionId)
      sessionsRef.current = next
      return next
    })
    if (archived) {
      const nextQueues = { ...queuesRef.current }
      delete nextQueues[sessionId]
      queuesRef.current = nextQueues
      setQueues(nextQueues)
    }
    notify(archived ? '已归档 Claude 会话' : '已恢复 Claude 会话', 'info', undefined, { threadId: sessionId, silent: archived })
  }, [notify])

  return {
    status,
    notify,
    forkSession,
    forkingTurnId,
    loaded,
    sessions,
    threads,
    details,
    activeTurnIds,
    sessionActivities,
    approvals,
    queues,
    models,
    sessionSettings,
    busy,
    refresh,
    settingsForSession,
    updateSessionSettings,
    refreshContext,
    onTurnCompleted,
    onUserInputRequested,
    onMessageAccepted,
    selectSession,
    isEmptyDraftCandidate,
    isDiscardingDraft,
    keepDraftSession,
    discardEmptyDraft,
    createSession,
    sendMessage,
    stopTurn,
    editQueue: (sessionId: string, queueId: string, text: string) => editQueue(sessionId, queueId, text),
    removeQueue: (sessionId: string, queueId: string) => removeQueue(sessionId, queueId),
    promoteQueue: (sessionId: string, item: QueuedSubmission) => promoteQueue(sessionId, item),
    startQueue: (sessionId: string) => startQueue(sessionId),
    answerApproval,
    renameSession,
    applyGeneratedTitle,
    changeSessionWorkspace,
    setSessionCwd,
    archiveSession: (sessionId: string) => setArchived(sessionId, true),
    unarchiveSession: (sessionId: string) => setArchived(sessionId, false),
  }
}

function sessionThread(session: ClaudeSessionRecord, active = false): Thread {
  return {
    id: session.id,
    provider: 'claude',
    forkedFromId: session.forkedFromId,
    sessionId: session.providerSessionId ?? undefined,
    harnessRelay: session.harnessRelay,
    preview: '',
    cwd: session.cwd,
    name: session.title,
    createdAt: session.createdAt / 1_000,
    updatedAt: session.updatedAt / 1_000,
    recencyAt: session.updatedAt / 1_000,
    status: active ? { type: 'active', activeFlags: [] } : { type: 'idle' },
    ephemeral: false,
    canAcceptDirectInput: true,
    gitInfo: null,
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function parseSessionSettings(value: string | null): Record<string, ClaudeSessionSettings> {
  if (!value) return {}
  try {
    const raw = JSON.parse(value)
    if (!raw || typeof raw !== 'object') return {}
    const result: Record<string, ClaudeSessionSettings> = {}
    for (const [sessionId, candidate] of Object.entries(raw)) {
      if (!candidate || typeof candidate !== 'object') continue
      const input = candidate as Record<string, unknown>
      const permissionMode = input.permissionMode === 'acceptEdits' || input.permissionMode === 'plan'
        || input.permissionMode === 'dontAsk' || input.permissionMode === 'bypassPermissions'
        ? input.permissionMode
        : 'default'
      result[sessionId] = {
        model: typeof input.model === 'string' && input.model ? input.model : null,
        ...(typeof input.modelOption === 'string' && input.modelOption ? { modelOption: input.modelOption } : {}),
        ...(typeof input.modelDisplayName === 'string' && input.modelDisplayName ? { modelDisplayName: input.modelDisplayName } : {}),
        effort: typeof input.effort === 'string' && input.effort ? input.effort : null,
        permissionMode,
      }
    }
    return result
  } catch {
    return {}
  }
}

function emptyTokenBreakdown() {
  return {
    totalTokens: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  }
}

function unavailableStatus(error: string): ClaudeRuntimeStatus {
  return {
    available: false,
    managed: false,
    running: false,
    nodePath: null,
    claudePath: null,
    daemonPath: null,
    socketPath: null,
    error,
  }
}

function eventSequence(event: ClaudeAdapterEvent): number | null {
  return typeof event.seq === 'number' && Number.isSafeInteger(event.seq) ? event.seq : null
}
