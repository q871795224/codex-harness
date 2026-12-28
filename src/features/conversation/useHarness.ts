import type { AgentMember } from '../../core/teams/types'
import { isPureRelayDispatch, isRelayDispatchTool } from '../../core/domain/relayDispatch'
import { isStructuredCodexTaskThread } from '../../core/runtime/structuredCodexTask'
import { pendingRouteKey, readRouteRecord, completeRouteFeedback, recordRouteFeedback, relatedWorkspaceInput, routeWorkspace, updateRouteRecord, writeRouteRecord, type RouteRecord } from '../../core/workspace-router/service'
import { questionRequestIdentity } from '../../core/questions/identity'
import type { QuestionEvent } from '../../core/questions/types'
import type { MessageReference } from '../../core/domain/codex'
import { restartedMessageReferences, saveMessageReferences } from './messageReferences'
import { ASYNC_USER_INPUT_METHOD, asyncUserInputAnswer, asyncUserInputRequest } from './asyncUserInput'
import type { UserInputResponse } from './userInputRequest'
import { notifications } from '../../core/notifications/service'
import { errorDetails, type NotificationLevel } from '../../core/notifications/store'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AppServerEvent,
  AppearancePreferences,
  ApprovalRequest,
  Badge,
  CodexTurnTrigger,
  FollowUpMode,
  FontSize,
  FontSizeArea,
  JsonObject,
  KeyboardPreferences,
  HarnessActionId,
  NavigationLayout,
  NavigationPreferences,
  PendingSteer,
  QueuedSubmission,
  RecapGenerationSettings,
  Thread,
  ThreadDetail,
  ThreadCodexSettings,
  ThreadItem,
  ThreadSort,
  ThreadTokenUsage,
  TurnPlanStep,
  ThreadUiState,
  Theme,
  ThreadTitleGenerationSettings,
  UserInput,
  Workspace,
  WorkspaceSort,
  SendShortcut,
} from '../../core/domain/codex'
import { yoloModeSettings } from '../codex/yoloMode'
import type { ConversationStartOptions } from '../../core/domain/conversationProvider'
import {
  DEFAULT_RECAP_GENERATION,
  DEFAULT_THREAD_TITLE_GENERATION,
  defaultFontSizePreferences,
  emptyThreadDetail,
  EPHEMERAL_THREAD_DISABLED_CONFIG,
  isActive,
  normalizeFontSize,
  normalizeFollowUpMode,
  normalizeSendShortcut,
  normalizeSidebarListSplitRatio,
  normalizeSidebarWidth,
  normalizeSidebarUnpinnedCount,
  normalizeTheme,
  rebaseSandboxPolicy,
  textInput,
  threadTitle,
  touchThreadActivity,
  withInitialThreadPreview,
} from '../../core/domain/codex'
import type { TurnCompletedEvent } from '../../core/conversations/types'
import { diagnosticErrorCode, recordWorkspaceContextDiagnostic, runtime, type ClientDiagnostic } from '../../core/runtime/bridge'
import { appServer, type ResumeThreadResponse, type StartThreadResponse } from '../../core/runtime/appServerClient'
import { defaultHarnessActionShortcuts } from '../actions/harnessActions'
import {
  defaultConversationStatsPreferences,
  normalizeConversationStatsPreferences,
  type ConversationStatsPreferences,
} from './conversationStatsConfig'
import {
  activateTurn,
  completeTurn,
  deriveForeignActive,
  ownsStartedTurn,
  syncResumedTurn,
  type ActiveTurnOwnership,
} from './turnOwnership'
import { reduceThreadDetailEvent } from './conversationEventReducer'
import {
  eventPermissionProfile,
  eventSandboxPolicy,
  eventThreadId,
  eventThreadItem,
  eventThreadSettings,
  eventTurn,
  parseEventTokenUsage,
  parseEventTurnPlan,
} from './conversationEventParser'
import { isServerRequestMethod, serverRequestResponse } from './approvalFlow'
import {
  APPEARANCE_PREFERENCES_KEY,
  CONVERSATION_STATS_PREFERENCES_KEY,
  defaultAppearancePreferences,
  defaultKeyboardPreferences,
  defaultNavigationPreferences,
  KEYBOARD_PREFERENCES_KEY,
  loadHarnessBootstrap,
  NAVIGATION_PREFERENCES_KEY,
  RECAP_GENERATION_KEY,
  THREAD_TITLE_GENERATION_KEY,
  togglePinnedIdentifier,
} from './harnessBootstrap'
import { subscribeHarnessRuntime } from './harnessSubscriptions'
import { archiveThreadsBefore, listAllThreads, listThreadPage, type ThreadViewMode } from './threadCatalog'
import { prependOlderTurns } from './threadHistory'
import { createProjectDocService } from '../../core/project-docs/service'
import { finishProjectTitle, projectTitleInstructions, readTitleProject } from './projectTitle'
import { reduceTitleGeneratorEvent, type TitleGeneratorState } from './titleGenerator'
import { titleMessageContext } from './titleMessageContext'
import {
  recapHistoryText,
  recapPrompt,
  reduceRecapGeneratorEvent,
  type RecapGeneratorState,
  type RecapHistoryMessage,
} from './recapGenerator'
import { groupTranscriptTurns } from './transcript'
import {
  archivedThreadDetail,
  draftThreadStartRequest,
  isArchivedThreadError,
  isFirstUserTurn,
  activeThreadIdsForRecovery,
  resumedThreadDetail,
  resumeThreadWithRetry,
  resumeThreadRequest,
  runtimeThreadSettings,
  shouldDiscardDraftThread,
  shouldRecreateDraftThread,
  startedThreadDetail,
  threadPermissionOverrides,
  threadTitlePrompt,
  threadTurnContext,
  turnStartRequest,
} from './threadLifecycle'
import { promoteQueuedSubmission, restartInputs, submitActiveTurnInput } from './turnQueue'

export { parseThreadTitleGenerationSettings } from './harnessBootstrap'

export type ThreadSelectionSource =
  | 'sidebar'
  | 'keyboard-shortcut'
  | 'notification'
  | 'agent-run'
  | 'restore'
  | 'fork'
  | 'transport-recovery'
  | 'open-thread'
  | 'unknown'

type ViewMode = ThreadViewMode

type DetailDeltaType = 'agentMessageDelta' | 'commandOutputDelta'

interface TrackedSteer {
  threadId: string
  turnId: string
  pending: PendingSteer | null
}

interface PendingDetailDelta {
  threadId: string
  itemId: string
  type: DetailDeltaType
  delta: string
}

function newClientId(): string {
  return crypto.randomUUID()
}

function recordTitleDiagnostic(diagnostic: Omit<ClientDiagnostic, 'area'>): void {
  void runtime.recordClientDiagnostic({ area: 'thread-title', ...diagnostic }).catch(() => undefined)
}

function recordRecapDiagnostic(diagnostic: Omit<ClientDiagnostic, 'area'>): void {
  void runtime.recordClientDiagnostic({ area: 'conversation-recap', ...diagnostic }).catch(() => undefined)
}

function isMissingRollout(error: unknown): boolean {
  return messageOf(error).toLowerCase().includes('no rollout found')
}

export function useHarness() {
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [bootError, setBootError] = useState<string | null>(null)
  const [threads, setThreads] = useState<Thread[]>([])
  const [workspaceCatalog, setWorkspaces] = useState<Workspace[]>([])
  const [threadRoots, setThreadRoots] = useState<Record<string, string | null>>({})
  const [threadGitCwds, setThreadGitCwds] = useState<Record<string, string>>({})
  const assistantThreadRef = useRef<string | null>(null)
  const assistantStartRef = useRef<Promise<string> | null>(null)
  const [threadStates, setThreadStates] = useState<Record<string, ThreadUiState>>({})
  const [details, setDetails] = useState<Record<string, ThreadDetail>>({})
  const [threadTokenUsages, setThreadTokenUsages] = useState<Record<string, ThreadTokenUsage>>({})
  const [threadPlans, setThreadPlans] = useState<Record<string, TurnPlanStep[]>>({})
  const [navigation, setNavigation] = useState<NavigationPreferences>(defaultNavigationPreferences)
  const navigationRef = useRef(navigation)
  const navigationWrite = useRef(Promise.resolve())
  const workspaces = useMemo(() => workspaceCatalog.filter((workspace) => !navigation.hiddenWorkspaceRoots.includes(workspace.root)), [workspaceCatalog, navigation.hiddenWorkspaceRoots])
  const [appearance, setAppearance] = useState<AppearancePreferences>(defaultAppearancePreferences)
  const [keyboard, setKeyboard] = useState<KeyboardPreferences>(defaultKeyboardPreferences)
  const [conversationStats, setConversationStatsState] = useState<ConversationStatsPreferences>(defaultConversationStatsPreferences)
  const [threadTitleGeneration, setThreadTitleGenerationState] = useState<ThreadTitleGenerationSettings>(DEFAULT_THREAD_TITLE_GENERATION)
  const [recapGeneration, setRecapGenerationState] = useState<RecapGenerationSettings>(DEFAULT_RECAP_GENERATION)
  const [automaticWorkspaces, setAutomaticWorkspaces] = useState<Record<string, boolean>>({})
  const automaticWorkspacesRef = useRef<Record<string, boolean>>({})
  const submittingThreadsRef = useRef(new Set<string>())
  const migratedDraftProjectsRef = useRef(new Set<string>())
  const [draftOrigins, setDraftOrigins] = useState<Record<string, string>>({})
  const draftOriginsRef = useRef<Record<string, string>>({})
  const draftReplacementListenersRef = useRef(new Set<(from: string, to: string) => void>())
  const onDraftThreadReplaced = useCallback((listener: (from: string, to: string) => void) => {
    draftReplacementListenersRef.current.add(listener)
    return () => { draftReplacementListenersRef.current.delete(listener) }
  }, [])
  const [routeRecords, setRouteRecords] = useState<Record<string, RouteRecord>>({})
  const [recapBanner, setRecapBanner] = useState<{ threadId: string; text: string; createdAt: number } | null>(null)
  const [queues, setQueues] = useState<Record<string, QueuedSubmission[]>>({})
  const [approvals, setApprovals] = useState<Record<string, ApprovalRequest[]>>({})
  const [pendingSteers, setPendingSteers] = useState<Record<string, PendingSteer[]>>({})
  const trackedSteersRef = useRef(new Map<string, TrackedSteer>())
  const publishPendingSteers = useCallback((threadId: string) => {
    const pending = [...trackedSteersRef.current.values()].flatMap((steer) =>
      steer.threadId === threadId && steer.pending ? [steer.pending] : [])
    setPendingSteers((current) => ({ ...current, [threadId]: pending }))
  }, [])

  const trackSteer = useCallback(async (
    threadId: string, turnId: string, clientId: string, submit: () => Promise<PendingSteer | null>,
  ) => {
    const tracked: TrackedSteer = { threadId, turnId, pending: null }
    // The user item can arrive before the steer RPC returns.
    trackedSteersRef.current.set(clientId, tracked)
    try {
      const pending = await submit()
      if (trackedSteersRef.current.get(clientId) !== tracked) return
      if (pending) {
        tracked.pending = pending
        publishPendingSteers(threadId)
      } else {
        trackedSteersRef.current.delete(clientId)
      }
    } catch (error) {
      if (trackedSteersRef.current.get(clientId) === tracked) trackedSteersRef.current.delete(clientId)
      throw error
    }
  }, [publishPendingSteers])

  const submitTrackedActiveInput = useCallback(async (params: Parameters<typeof submitActiveTurnInput>[1]) => {
    if (params.mode === 'queue') {
      await submitActiveTurnInput(appServer, params)
      return
    }
    await trackSteer(params.threadId, params.activeTurnId, params.clientUserMessageId, async () => {
      const result = await submitActiveTurnInput(appServer, params)
      return result.kind === 'steered' ? result.pending : null
    })
  }, [trackSteer])

  const acknowledgeSteer = useCallback((threadId: string, turnId: string, item: ThreadItem) => {
    if (item.type !== 'userMessage' || typeof item.clientId !== 'string') return
    const tracked = trackedSteersRef.current.get(item.clientId)
    if (tracked?.threadId !== threadId || tracked.turnId !== turnId) return
    trackedSteersRef.current.delete(item.clientId)
    if (tracked.pending) publishPendingSteers(threadId)
  }, [publishPendingSteers])
  const [activeTurnIds, setActiveTurnIds] = useState<Record<string, string>>({})
  const [startingThreadIds, setStartingThreadIds] = useState<Record<string, boolean>>({})
  const [ownedActiveThreads, setOwnedActiveThreads] = useState<Record<string, boolean>>({})
  const [takeoverTurnIds, setTakeoverTurnIds] = useState<Record<string, string | undefined>>({})
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null)
  const [workspaceSelection, setSelectedWorkspaceRoot] = useState<string | null>(null)
  const selectedWorkspaceRoot = workspaceSelection && navigation.hiddenWorkspaceRoots.includes(workspaceSelection)
    ? workspaces[0]?.root ?? null
    : workspaceSelection
  const [nextThreadCwd, setNextThreadCwd] = useState<string | null>(null)
  const [viewMode, setViewModeState] = useState<ViewMode>('active')
  const viewModeRef = useRef<ViewMode>('active')
  const threadListRequestRef = useRef(0)
  const threadSearchRef = useRef('')
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [submissionPhases, setSubmissionPhases] = useState<Partial<Record<string, 'sending' | 'routing'>>>({})
  const setSubmissionPhase = useCallback((threadId: string, phase: 'sending' | 'routing' | null) => {
    setSubmissionPhases((current) => {
      if (phase) return { ...current, [threadId]: phase }
      const next = { ...current }
      delete next[threadId]
      return next
    })
  }, [])
  const [forkingTurnId, setForkingTurnId] = useState<string | null>(null)

  const selectedThreadIdRef = useRef<string | null>(null)
  const nextThreadCwdRef = useRef<string | null>(null)
  const threadsRef = useRef<Thread[]>([])
  const pendingRestartRef = useRef(new Map<string, Set<string>>())
  const locallyStartingRef = useRef(new Set<string>())
  const unstartedDraftThreadIdsRef = useRef(new Set<string>())
  const pendingCatalogThreadIdsRef = useRef(new Set<string>())
  const draftContentThreadIdsRef = useRef(new Set<string>())
  const draftInitialCwdsRef = useRef(new Map<string, string>())
  const unloadedDraftSettingsRef = useRef(new Map<string, Partial<ThreadCodexSettings>>())
  const pendingDraftSettingsRef = useRef(new Map<string, Promise<void>>())
  const activeTurnIdsRef = useRef<Record<string, string>>({})
  const ownedActiveThreadsRef = useRef<Record<string, boolean>>({})
  const completedTurnIdsRef = useRef(new Map<string, number>())
  const answeringQuestions = useRef(new Set<string>())
  const approvalsRef = useRef<Record<string, ApprovalRequest[]>>({})
  const detailsRef = useRef<Record<string, ThreadDetail>>({})
  const pendingDetailDeltasRef = useRef(new Map<string, PendingDetailDelta>())
  const detailDeltaFrameRef = useRef<number | null>(null)
  const threadMappingVersionsRef = useRef<Record<string, number>>({})
  const generatingTitlesRef = useRef(new Set<string>())
  const attemptedTitleThreadsRef = useRef(new Set<string>())
  const titleGeneratorsRef = useRef(new Map<string, TitleGeneratorState>())
  const titleGeneratorResolversRef = useRef(new Map<string, (title: string | null) => void>())
  const threadTitleGenerationRef = useRef(threadTitleGeneration)
  const recapGeneratorsRef = useRef(new Map<string, RecapGeneratorState>())
  const recapGenerationRef = useRef(recapGeneration)
  const recapUnfocusedSinceRef = useRef<number | null>(null)
  const recapLastTurnFinishedAtRef = useRef<number | null>(null)
  const recapCompletedTurnsRef = useRef(0)
  const recapLastRecappedCountRef = useRef<number | null>(null)
  const recapTimerRef = useRef<number | null>(null)
  const recapInFlightThreadRef = useRef<string | null>(null)
  const questionListenersRef = useRef(new Set<(event: QuestionEvent) => void>())
  const onUserInputRequested = useCallback((listener: (event: QuestionEvent) => void) => {
    questionListenersRef.current.add(listener)
    return () => { questionListenersRef.current.delete(listener) }
  }, [])

  const messageAcceptedListenersRef = useRef(new Set<(threadId: string) => void>())
  const turnCompletedListenersRef = useRef(new Set<(event: TurnCompletedEvent) => void>())
  const transportRecoveryTimerRef = useRef<number | null>(null)

  const setViewMode = useCallback((mode: ViewMode) => {
    if (viewModeRef.current === mode) return
    viewModeRef.current = mode
    ++threadListRequestRef.current
    threadsRef.current = []
    setThreads([])
    setViewModeState(mode)
  }, [])

  useEffect(() => { selectedThreadIdRef.current = selectedThreadId }, [selectedThreadId])
  useEffect(() => { threadsRef.current = threads }, [threads])
  useEffect(() => { approvalsRef.current = approvals }, [approvals])
  useEffect(() => { detailsRef.current = details }, [details])
  useEffect(() => { threadTitleGenerationRef.current = threadTitleGeneration }, [threadTitleGeneration])
  useEffect(() => { recapGenerationRef.current = recapGeneration }, [recapGeneration])

  const rememberNextThreadCwd = useCallback((cwd: string | null) => {
    nextThreadCwdRef.current = cwd
    setNextThreadCwd(cwd)
  }, [])

  const onMessageAccepted = useCallback((listener: (threadId: string) => void) => {
    messageAcceptedListenersRef.current.add(listener)
    return () => { messageAcceptedListenersRef.current.delete(listener) }
  }, [])

  const onTurnCompleted = useCallback((listener: (event: TurnCompletedEvent) => void) => {
    turnCompletedListenersRef.current.add(listener)
    return () => { turnCompletedListenersRef.current.delete(listener) }
  }, [])

  const commitTurnOwnership = useCallback((next: ActiveTurnOwnership) => {
    activeTurnIdsRef.current = next.activeTurnIds
    ownedActiveThreadsRef.current = next.ownedActiveThreads
    setActiveTurnIds(next.activeTurnIds)
    setOwnedActiveThreads(next.ownedActiveThreads)
  }, [])

  const setThreadStarting = useCallback((threadId: string, starting: boolean) => {
    setStartingThreadIds((current) => {
      if (starting) {
        if (current[threadId]) return current
        return { ...current, [threadId]: true }
      }
      if (!current[threadId]) return current
      const next = { ...current }
      delete next[threadId]
      return next
    })
  }, [])

  const notify = useCallback((message: string, kind: NotificationLevel = 'info', error?: unknown, context?: { threadId?: string; workspaceRoot?: string; silent?: boolean }) => {
    if (context?.silent) return
    const feedback = { id: crypto.randomUUID(), level: kind, title: message, threadId: context?.threadId,
      details: error === undefined ? undefined : errorDetails(error) }
    notifications.showFeedback(feedback)
    // Keep the existing desktop-pet error signal while excluding operation feedback from the center.
    if (kind === 'error') notifications.publish({ ...feedback, source: '会话', diagnostic: false, workspaceRoot: context?.workspaceRoot })
  }, [])

  const setAutomaticWorkspace = useCallback(async (threadId: string, automatic: boolean) => {
    await runtime.setAppState(pendingRouteKey(threadId), automatic ? 'true' : 'false')
    automaticWorkspacesRef.current = { ...automaticWorkspacesRef.current, [threadId]: automatic }
    setAutomaticWorkspaces(automaticWorkspacesRef.current)
  }, [])

  useEffect(() => {
    if (!selectedThreadId) return
    let disposed = false
    const id = selectedThreadId
    void Promise.all([runtime.getAppState(pendingRouteKey(id)), readRouteRecord(id)]).then(([pending, record]) => {
      if (disposed) return
      if (automaticWorkspacesRef.current[id] === undefined) {
        automaticWorkspacesRef.current = { ...automaticWorkspacesRef.current, [id]: pending === 'true' }
        setAutomaticWorkspaces(automaticWorkspacesRef.current)
      }
      if (record) setRouteRecords((current) => ({ ...current, [id]: record }))
    }).catch((error) => notify('无法读取工作区路由记录', 'warning', error, { threadId: id }))
    return () => { disposed = true }
  }, [selectedThreadId, notify])

  const giveRouteFeedback = useCallback(async (threadId: string, accurate: boolean, actual: string | null = null) => {
    try {
      const record = await readRouteRecord(threadId)
      if (!record) throw new Error('路由记录不存在')
      const saved = await recordRouteFeedback(record, accurate ? 'accurate' : 'inaccurate', actual)
      setRouteRecords((current) => ({ ...current, [threadId]: saved }))
    } catch (error) { notify('无法保存路由反馈', 'error', error, { threadId }); throw error }
  }, [notify])

  const completeRouteFeedbackOnSend = useCallback(async (threadId: string, messageId: string) => {
    // Project success cards share the router card's accepted-send boundary.
    for (const listener of messageAcceptedListenersRef.current) listener(threadId)
    try {
      const record = await readRouteRecord(threadId)
      if (!record || record.status !== 'started' || record.feedbackDismissedAt) return
      const saved = await completeRouteFeedback(record, messageId)
      setRouteRecords((current) => ({ ...current, [threadId]: saved }))
    } catch (error) { notify('消息已发送，但路由反馈保存失败', 'warning', error, { threadId }) }
  }, [notify])

  const saveNavigation = useCallback((change: (current: NavigationPreferences) => NavigationPreferences) => {
    const next = change(navigationRef.current)
    navigationRef.current = next
    setNavigation(next)
    const save = navigationWrite.current.then(() => runtime.setAppState(NAVIGATION_PREFERENCES_KEY, JSON.stringify(next)))
    navigationWrite.current = save.catch(() => undefined)
    return save
  }, [])

  const updateNavigation = useCallback((change: (current: NavigationPreferences) => NavigationPreferences) => {
    void saveNavigation(change).catch(() => undefined)
  }, [saveNavigation])

  const setNavigationLayout = useCallback((layout: NavigationLayout) => {
    updateNavigation((current) => ({ ...current, layout }))
  }, [updateNavigation])

  const setThreadSort = useCallback((sort: ThreadSort) => {
    updateNavigation((current) => ({ ...current, sort }))
  }, [updateNavigation])

  const setWorkspaceSort = useCallback((workspaceSort: WorkspaceSort) => {
    updateNavigation((current) => ({ ...current, workspaceSort }))
  }, [updateNavigation])

  const setSidebarUnpinnedCount = useCallback((value: number) => {
    updateNavigation((current) => ({ ...current, sidebarUnpinnedCount: normalizeSidebarUnpinnedCount(value) }))
  }, [updateNavigation])

  const setSidebarWidth = useCallback((sidebarWidth: number) => {
    updateNavigation((current) => ({ ...current, sidebarWidth: normalizeSidebarWidth(sidebarWidth) }))
  }, [updateNavigation])

  const setSidebarListSplitRatio = useCallback((sidebarListSplitRatio: number) => {
    updateNavigation((current) => ({ ...current, sidebarListSplitRatio: normalizeSidebarListSplitRatio(sidebarListSplitRatio) }))
  }, [updateNavigation])

  const setSidebarCollapsed = useCallback((sidebarCollapsed: boolean) => {
    updateNavigation((current) => ({ ...current, sidebarCollapsed }))
  }, [updateNavigation])

  const setManualThreadOrder = useCallback((manualThreadOrder: string[]) => {
    updateNavigation((current) => ({
      ...current,
      manualThreadOrder: [...new Set(manualThreadOrder.filter((id) => Boolean(id)))].slice(0, 500),
    }))
  }, [updateNavigation])

  const toggleThreadPinned = useCallback((threadId: string) => {
    updateNavigation((current) => ({
      ...current,
      pinnedThreadIds: togglePinnedIdentifier(current.pinnedThreadIds, threadId),
    }))
  }, [updateNavigation])

  const setThreadPinned = useCallback((threadId: string, pinned: boolean) => saveNavigation((current) => ({
    ...current,
    pinnedThreadIds: current.pinnedThreadIds.includes(threadId) === pinned
      ? current.pinnedThreadIds
      : togglePinnedIdentifier(current.pinnedThreadIds, threadId),
  })), [saveNavigation])

  const toggleWorkspacePinned = useCallback((workspaceRoot: string) => {
    updateNavigation((current) => ({
      ...current,
      pinnedWorkspaceRoots: togglePinnedIdentifier(current.pinnedWorkspaceRoots, workspaceRoot),
    }))
  }, [updateNavigation])

  const setFontSize = useCallback((area: FontSizeArea, fontSize: FontSize) => {
    setAppearance((current) => {
      const fontSizes = { ...current.fontSizes, [area]: normalizeFontSize(fontSize) }
      const next = { ...current, fontSizes }
      void runtime.setAppState(APPEARANCE_PREFERENCES_KEY, JSON.stringify(next)).catch(() => undefined)
      return next
    })
  }, [])

  const resetFontSizes = useCallback(() => {
    setAppearance((current) => {
      const next = { ...current, fontSizes: defaultFontSizePreferences() }
      void runtime.setAppState(APPEARANCE_PREFERENCES_KEY, JSON.stringify(next)).catch(() => undefined)
      return next
    })
  }, [])

  const setTheme = useCallback((theme: Theme) => {
    setAppearance((current) => {
      const next = { ...current, theme: normalizeTheme(theme) }
      void runtime.setAppState(APPEARANCE_PREFERENCES_KEY, JSON.stringify(next)).catch(() => undefined)
      return next
    })
  }, [])

  const setSendShortcut = useCallback((sendShortcut: SendShortcut) => {
    setKeyboard((current) => {
      const next = { ...current, sendShortcut: normalizeSendShortcut(sendShortcut) }
      void runtime.setAppState(KEYBOARD_PREFERENCES_KEY, JSON.stringify(next)).catch(() => undefined)
      return next
    })
  }, [])

  const setFollowUpMode = useCallback((followUpMode: FollowUpMode) => {
    setKeyboard((current) => {
      const next = { ...current, followUpMode: normalizeFollowUpMode(followUpMode) }
      void runtime.setAppState(KEYBOARD_PREFERENCES_KEY, JSON.stringify(next)).catch(() => undefined)
      return next
    })
  }, [])

  const setActionShortcut = useCallback((actionId: HarnessActionId, shortcut: string) => {
    setKeyboard((current) => {
      const next = { ...current, actionShortcuts: { ...current.actionShortcuts, [actionId]: shortcut } }
      void runtime.setAppState(KEYBOARD_PREFERENCES_KEY, JSON.stringify(next)).catch(() => undefined)
      return next
    })
  }, [])

  const resetActionShortcuts = useCallback(() => {
    setKeyboard((current) => {
      const next = { ...current, actionShortcuts: { ...defaultHarnessActionShortcuts } }
      void runtime.setAppState(KEYBOARD_PREFERENCES_KEY, JSON.stringify(next)).catch(() => undefined)
      return next
    })
  }, [])

  const setThreadTitleGeneration = useCallback((next: ThreadTitleGenerationSettings) => {
    threadTitleGenerationRef.current = next
    setThreadTitleGenerationState(next)
    void runtime.setAppState(THREAD_TITLE_GENERATION_KEY, JSON.stringify(next)).catch(() => undefined)
  }, [])

  const setRecapGeneration = useCallback((next: RecapGenerationSettings) => {
    recapGenerationRef.current = next
    setRecapGenerationState(next)
    void runtime.setAppState(RECAP_GENERATION_KEY, JSON.stringify(next)).catch(() => undefined)
  }, [])

  const setConversationStats = useCallback((next: ConversationStatsPreferences) => {
    const normalized = normalizeConversationStatsPreferences(next)
    setConversationStatsState(normalized)
    void runtime.setAppState(CONVERSATION_STATS_PREFERENCES_KEY, JSON.stringify(normalized)).catch(() => undefined)
  }, [])

  const handleTransportDisconnect = useCallback(() => {
    approvalsRef.current = {}
    setApprovals({})
    const active = activeTurnIdsRef.current
    if (Object.keys(active).length === 0) return

    setThreads((current) => current.map((thread) => active[thread.id]
      ? touchThreadActivity({ ...thread, status: { type: 'active', activeFlags: [] } })
      : thread))
    setDetails((current) => {
      let next = current
      for (const [threadId, turnId] of Object.entries(active)) {
        const detail = next[threadId]
        if (!detail || detail.activeTurnId === turnId) continue
        if (next === current) next = { ...current }
        next[threadId] = {
          ...detail,
          activeTurnId: turnId,
          foreignActive: ownedActiveThreadsRef.current[threadId] !== true,
        }
      }
      return next
    })
  }, [])


  const updateThread = useCallback((threadId: string, change: (thread: Thread) => Thread) => {
    setThreads((current) => current.map((thread) => thread.id === threadId ? change(thread) : thread))
  }, [])

  const upsertThread = useCallback((nextThread: Thread) => {
    setThreads((current) => {
      const index = current.findIndex((thread) => thread.id === nextThread.id)
      if (index < 0) return [nextThread, ...current]
      const copy = [...current]
      copy[index] = { ...copy[index], ...nextThread }
      return copy
    })
  }, [])

  const updateDetail = useCallback((threadId: string, change: (detail: ThreadDetail) => ThreadDetail) => {
    setDetails((current) => {
      const thread = threadsRef.current.find((candidate) => candidate.id === threadId)
      const detail = current[threadId] ?? (thread ? emptyThreadDetail(thread) : undefined)
      return detail ? { ...current, [threadId]: change(detail) } : current
    })
  }, [])

  const flushDetailDeltas = useCallback(() => {
    detailDeltaFrameRef.current = null
    const pending = [...pendingDetailDeltasRef.current.values()]
    pendingDetailDeltasRef.current.clear()
    if (pending.length === 0) return
    setDetails((current) => {
      let next = current
      for (const delta of pending) {
        const detail = next[delta.threadId]
        if (!detail) continue
        const event = delta.type === 'agentMessageDelta'
          ? { type: 'agentMessageDelta' as const, itemId: delta.itemId, delta: delta.delta }
          : { type: 'commandOutputDelta' as const, itemId: delta.itemId, delta: delta.delta }
        const updated = reduceThreadDetailEvent(detail, event)
        if (next === current) next = { ...current }
        next[delta.threadId] = updated
      }
      return next
    })
  }, [])

  const queueDetailDelta = useCallback((threadId: string, type: DetailDeltaType, itemId: string, delta: string) => {
    if (!delta) return
    const key = `${type}:${threadId}:${itemId}`
    const previous = pendingDetailDeltasRef.current.get(key)
    pendingDetailDeltasRef.current.set(key, previous
      ? { ...previous, delta: previous.delta + delta }
      : { threadId, itemId, type, delta })
    if (detailDeltaFrameRef.current === null) {
      detailDeltaFrameRef.current = window.requestAnimationFrame(flushDetailDeltas)
    }
  }, [flushDetailDeltas])

  useEffect(() => () => {
    if (detailDeltaFrameRef.current !== null) window.cancelAnimationFrame(detailDeltaFrameRef.current)
    detailDeltaFrameRef.current = null
    pendingDetailDeltasRef.current.clear()
  }, [])

  const persistBadge = useCallback((threadId: string, badge: Badge, lastReadAt: number | null = null) => {
    if (assistantThreadRef.current === threadId) return
    setThreadStates((current) => ({
      ...current,
      [threadId]: {
        threadId,
        lastReadAt: lastReadAt ?? current[threadId]?.lastReadAt ?? null,
        badge,
      },
    }))
    void runtime.setThreadState(threadId, lastReadAt, badge).catch(() => undefined)
  }, [])

  const markThreadRead = useCallback((threadId: string) => {
    const now = Date.now()
    const hasApproval = (approvalsRef.current[threadId] ?? []).length > 0
    persistBadge(threadId, hasApproval ? 'approval' : null, now)
  }, [persistBadge])

  const mapThreadRoots = useCallback(async (nextThreads: Thread[]) => {
    const paths = [...new Set(nextThreads.map((thread) => thread.cwd).filter(Boolean))]
    if (paths.length === 0) return
    const mappings = new Map(nextThreads.map((thread) => {
      const version = (threadMappingVersionsRef.current[thread.id] ?? 0) + 1
      threadMappingVersionsRef.current[thread.id] = version
      return [thread.id, { cwd: thread.cwd, version }]
    }))
    try {
      const mapped = await runtime.mapThreadWorkspaces(paths)
      setThreadRoots((current) => {
        const next = { ...current }
        for (const [threadId, mapping] of mappings) {
          if (threadMappingVersionsRef.current[threadId] !== mapping.version) continue
          next[threadId] = mapped[mapping.cwd]?.root ?? null
        }
        return next
      })
      setThreadGitCwds((current) => {
        const next = { ...current }
        for (const [threadId, mapping] of mappings) {
          if (threadMappingVersionsRef.current[threadId] !== mapping.version) continue
          next[threadId] = mapping.cwd
        }
        return next
      })
      setThreads((current) => current.map((thread) => {
        const mapping = mappings.get(thread.id)
        if (!mapping || threadMappingVersionsRef.current[thread.id] !== mapping.version || thread.cwd !== mapping.cwd) return thread
        const workspace = mapped[mapping.cwd]
        return { ...thread, gitInfo: workspace ? { branch: workspace.branch, sha: workspace.sha } : null }
      }))
      setDetails((current) => {
        let changed = false
        const next = { ...current }
        for (const [threadId, mapping] of mappings) {
          const detail = next[threadId]
          if (!detail || threadMappingVersionsRef.current[threadId] !== mapping.version || detail.thread.cwd !== mapping.cwd) continue
          const workspace = mapped[mapping.cwd]
          next[threadId] = {
            ...detail,
            thread: { ...detail.thread, gitInfo: workspace ? { branch: workspace.branch, sha: workspace.sha } : null },
          }
          changed = true
        }
        return changed ? next : current
      })
      const discovered = Object.values(mapped).filter((workspace): workspace is Workspace => workspace !== null)
      if (discovered.length > 0) {
        setWorkspaces((current) => {
          const byRoot = new Map(current.map((workspace) => [workspace.root, workspace]))
          for (const workspace of discovered) {
            const existing = byRoot.get(workspace.root)
            byRoot.set(workspace.root, existing ? { ...existing, name: workspace.name } : workspace)
          }
          return [...byRoot.values()]
        })
        setSelectedWorkspaceRoot((current) => current ?? discovered[0].root)
      }
    } catch {
      // A non-Git historic session is intentionally left in 未分组.
    }
  }, [])

  const refreshThreads = useCallback(async (mode: ViewMode = viewModeRef.current, searchTerm = threadSearchRef.current) => {
    const requestId = ++threadListRequestRef.current
    // App Server pages by activity, so an old conversation archived today may
    // be on the last page. Gather archive metadata before the sidebar sorts it.
    const response = mode === 'archived'
      ? { data: await listAllThreads(appServer, mode, searchTerm), nextCursor: null }
      : await listThreadPage(appServer, mode, searchTerm)
    // A previous view/search must never replace the current catalog.
    if (requestId !== threadListRequestRef.current || mode !== viewModeRef.current) return response.data
    const selectedId = selectedThreadIdRef.current
    const selectedThread = selectedId ? response.data.find((thread) => thread.id === selectedId) : undefined
    recordWorkspaceContextDiagnostic({
      level: 'info',
      event: 'thread.list.received',
      threadId: selectedId ?? undefined,
      method: 'thread/list',
      context: {
        source: 'useHarness.refreshThreads',
        viewMode: mode,
        searchTermChars: searchTerm.length,
        threadCount: response.data.length,
        selectedThreadId: selectedId,
        selectedThreadFound: Boolean(selectedThread),
        selectedThreadCwd: selectedThread?.cwd ?? null,
      },
    })
    setThreads((current) => {
      if (requestId !== threadListRequestRef.current || mode !== viewModeRef.current) return current
      // Keep local drafts and first submissions until thread/list acknowledges them.
      // turn/start acceptance alone does not make an earlier list snapshot current.
      for (const thread of response.data) pendingCatalogThreadIdsRef.current.delete(thread.id)
      const drafts = new Map<string, Thread>()
      if (mode === 'active') {
        for (const candidate of [...Object.values(detailsRef.current).map((detail) => detail.thread), ...current]) {
          if (candidate.harnessRelayParent && searchTerm.trim()) continue
          if (unstartedDraftThreadIdsRef.current.has(candidate.id) || pendingCatalogThreadIdsRef.current.has(candidate.id)) {
            drafts.set(candidate.id, candidate)
          }
        }
      }
      for (const thread of response.data) drafts.delete(thread.id)
      const next = [...drafts.values(), ...response.data]
      threadsRef.current = next
      return next
    })
    setThreadRoots((current) => {
      const next = { ...current }
      for (const thread of response.data) delete next[thread.id]
      return next
    })
    setThreadGitCwds((current) => {
      const next = { ...current }
      for (const thread of response.data) delete next[thread.id]
      return next
    })
    void mapThreadRoots(response.data)
    return response.data
  }, [mapThreadRoots])

  const loadQueue = useCallback(async (threadId: string) => {
    try {
      const response = await appServer.listQueue(threadId)
      setQueues((current) => ({ ...current, [threadId]: response.data }))
    } catch (error) {
      notify('无法读取排队消息', 'error', error, { threadId })
    }
  }, [notify])

  const isUnstartedLocalThread = useCallback((threadId: string) => {
    const detail = detailsRef.current[threadId]
    return unstartedDraftThreadIdsRef.current.has(threadId)
      && Boolean(detail && detail.turns.length === 0 && detail.items.length === 0 && !detail.activeTurnId)
      && !locallyStartingRef.current.has(threadId)
      && !activeTurnIdsRef.current[threadId]
  }, [])

  const updateConversationSettings = useCallback(async (params: JsonObject) => {
    const threadId = typeof params.threadId === 'string' ? params.threadId : ''
    if (!isUnstartedLocalThread(threadId)) return appServer.updateThreadSettings(params)
    if (submittingThreadsRef.current.has(threadId)) throw new Error('消息正在发送，请稍候')

    const apply = async () => {
      if (!unloadedDraftSettingsRef.current.has(threadId)) {
        try {
          await appServer.updateThreadSettings(params)
          return
        } catch (error) {
          if (!isUnstartedLocalThread(threadId) || !/(thread (?:is )?not (?:found|loaded)|unknown thread|no rollout found)/i.test(messageOf(error))) throw error
        }
      }
      // Empty threads may be unloaded before App Server has a rollout to resume.
      // Retain the requested settings for the replacement at first send.
      const settings = { ...unloadedDraftSettingsRef.current.get(threadId), ...eventThreadSettings(params) }
      unloadedDraftSettingsRef.current.set(threadId, settings)
      updateDetail(threadId, detail => ({
        ...detail,
        model: settings.model ?? detail.model,
        threadSettings: { ...detail.threadSettings, ...settings },
      }))
    }
    const previous = pendingDraftSettingsRef.current.get(threadId)
    const pending = previous ? previous.then(apply, apply) : apply()
    pendingDraftSettingsRef.current.set(threadId, pending)
    try {
      await pending
    } finally {
      if (pendingDraftSettingsRef.current.get(threadId) === pending) pendingDraftSettingsRef.current.delete(threadId)
    }
  }, [isUnstartedLocalThread, updateDetail])

  const discardEmptyDraftThread = useCallback((threadId: string | null) => {
    if (!threadId || submittingThreadsRef.current.has(threadId) || !shouldDiscardDraftThread(
      isUnstartedLocalThread(threadId),
      draftContentThreadIdsRef.current.has(threadId),
    )) return
    unstartedDraftThreadIdsRef.current.delete(threadId)
    draftInitialCwdsRef.current.delete(threadId)
    unloadedDraftSettingsRef.current.delete(threadId)
    setThreads((current) => current.filter((thread) => thread.id !== threadId))
    setDetails((current) => {
      const next = { ...current }
      delete next[threadId]
      return next
    })
    setThreadRoots((current) => {
      const next = { ...current }
      delete next[threadId]
      return next
    })
    void appServer.deleteThread(threadId).catch((error) => {
      // A never-submitted local thread may have no persisted rollout to delete.
      if (isMissingRollout(error)) return
      notify('无法清理空白会话', 'error', error, { threadId })
      void refreshThreads()
    })
  }, [isUnstartedLocalThread, notify, refreshThreads])

  const setThreadDraftContent = useCallback((threadId: string, hasContent: boolean) => {
    if (!unstartedDraftThreadIdsRef.current.has(threadId)) return
    if (hasContent) draftContentThreadIdsRef.current.add(threadId)
    else draftContentThreadIdsRef.current.delete(threadId)
  }, [])

  const applyResumedThread = useCallback(async (threadId: string, response: ResumeThreadResponse, loadQueueAfter = true) => {
    const resumedDetail = resumedThreadDetail(response)
    for (const { turnId, item } of resumedDetail.items) acknowledgeSteer(threadId, turnId, item)
    const activeTurnId = resumedDetail.activeTurnId
    const ownership = syncResumedTurn({
      activeTurnIds: activeTurnIdsRef.current,
      ownedActiveThreads: ownedActiveThreadsRef.current,
    }, threadId, activeTurnId, response.harnessOwnership)
    commitTurnOwnership(ownership)
    setTakeoverTurnIds((current) => ({
      ...current,
      [threadId]: response.harnessOwnership?.canTakeOver ? response.harnessOwnership.turnId : undefined,
    }))
    const owned = ownership.ownedActiveThreads[threadId] === true
    const detail = { ...resumedDetail, foreignActive: activeTurnId !== null && !owned }
    detailsRef.current = { ...detailsRef.current, [threadId]: detail }
    setDetails((current) => ({ ...current, [threadId]: detail }))
    updateThread(threadId, (current) => ({ ...current, ...resumedDetail.thread }))
    void mapThreadRoots([resumedDetail.thread])
    if (loadQueueAfter) await loadQueue(threadId)
  }, [acknowledgeSteer, commitTurnOwnership, loadQueue, mapThreadRoots, updateThread])

  const takeOverThread = useCallback(async () => {
    const threadId = selectedThreadIdRef.current
    if (!threadId) return
    const turnId = activeTurnIdsRef.current[threadId]
    if (!turnId) return
    setBusy((current) => ({ ...current, takeover: true }))
    try {
      const response = await runtime.takeOverCodexThread(threadId, turnId)
      await applyResumedThread(threadId, response)
    } catch (error) {
      notify('无法接管会话', 'error', error, { threadId })
    } finally {
      setBusy((current) => ({ ...current, takeover: false }))
    }
  }, [applyResumedThread, notify])

  // Archived threads cannot be resumed; load them read-only through
  // `thread/read` + `thread/turns/list` so their history stays viewable.
  const loadArchivedThread = useCallback(async (threadId: string) => {
    const [read, turnsPage] = await Promise.all([
      appServer.readThread({ threadId, includeTurns: false }),
      appServer.listConversationTurns({ threadId, limit: 5, sortDirection: 'desc', itemsView: 'full' }),
    ])
    setDetails((current) => ({ ...current, [threadId]: archivedThreadDetail(read.thread, turnsPage) }))
    updateThread(threadId, (current) => ({ ...current, ...read.thread }))
    void mapThreadRoots([read.thread])
  }, [mapThreadRoots, updateThread])

  const selectThread = useCallback(async (threadId: string, selectionSource: ThreadSelectionSource = 'unknown') => {
    const previousThreadId = selectedThreadIdRef.current
    const listedThread = threadsRef.current.find((thread) => thread.id === threadId)
    const detailBeforeResume = detailsRef.current[threadId]
    recordWorkspaceContextDiagnostic({
      level: 'info',
      event: 'thread.selection.requested',
      threadId,
      method: 'thread/resume',
      context: {
        source: selectionSource,
        previousThreadId,
        selectedThreadIdBefore: previousThreadId,
        listedThreadCwd: listedThread?.cwd ?? null,
        detailCwdBefore: detailBeforeResume?.thread.cwd ?? null,
        requestedCwd: listedThread?.cwd ?? null,
      },
    })
    selectedThreadIdRef.current = threadId
    setSelectedThreadId(threadId)
    if (listedThread?.cwd) rememberNextThreadCwd(listedThread.cwd)
    if (previousThreadId !== threadId) discardEmptyDraftThread(previousThreadId)
    void runtime.setAppState('selectedThreadId', threadId).catch(() => undefined)
    markThreadRead(threadId)
    setBusy((current) => ({ ...current, [`load:${threadId}`]: true }))
    try {
      // Archived threads cannot be resumed; read them without changing archive state.
      if (viewModeRef.current === 'archived') {
        await loadArchivedThread(threadId)
        return
      }
      try {
        const response = await resumeThreadWithRetry(() => appServer.resumeThread(resumeThreadRequest(threadId, listedThread?.cwd)))
        const localThreadAtResponse = threadsRef.current.find((thread) => thread.id === threadId)
        const localDetailAtResponse = detailsRef.current[threadId]
        recordWorkspaceContextDiagnostic({
          level: 'info',
          event: 'thread.selection.resumed',
          threadId,
          method: 'thread/resume',
          context: {
            source: selectionSource,
            selectedThreadIdAtResponse: selectedThreadIdRef.current,
            selectedThreadMatches: selectedThreadIdRef.current === threadId,
            requestedCwd: listedThread?.cwd ?? null,
            localThreadCwdAtResponse: localThreadAtResponse?.cwd ?? null,
            localDetailCwdAtResponse: localDetailAtResponse?.thread.cwd ?? null,
            responseCwd: response.cwd ?? response.thread.cwd,
            responseRuntimeWorkspaceRoots: response.runtimeWorkspaceRoots,
            responseApplied: true,
          },
        })
        await applyResumedThread(threadId, response)
        if (selectedThreadIdRef.current === threadId) rememberNextThreadCwd(response.cwd ?? response.thread.cwd)
      } catch (error) {
        // A stale catalog can point at a thread another client archived.
        if (!isArchivedThreadError(error)) throw error
        await loadArchivedThread(threadId)
      }
    } catch (error) {
      recordWorkspaceContextDiagnostic({
        level: 'error',
        event: 'thread.selection.failed',
        threadId,
        method: 'thread/resume',
        errorCode: diagnosticErrorCode(error),
        context: {
          source: selectionSource,
          selectedThreadIdAtFailure: selectedThreadIdRef.current,
          requestedCwd: listedThread?.cwd ?? null,
        },
      })
      const thread = threadsRef.current.find((item) => item.id === threadId)
      if (thread?.canAcceptDirectInput && isMissingRollout(error)) {
        // `thread/start` creates a live, empty thread before its first turn is
        // materialized as a rollout. Keep its local settings: first submission
        // may recreate the thread in another cwd and must inherit permissions.
        setDetails((current) => current[threadId]
          ? current
          : { ...current, [threadId]: emptyThreadDetail(thread) })
        return
      }
      notify('无法恢复会话', 'error', error, { threadId })
    } finally {
      setBusy((current) => ({ ...current, [`load:${threadId}`]: false }))
    }
  }, [applyResumedThread, discardEmptyDraftThread, loadArchivedThread, markThreadRead, notify, rememberNextThreadCwd])

  const recoverActiveThreadSubscriptions = useCallback(async () => {
    const selectedId = selectedThreadIdRef.current
    const activeThreadIds = activeThreadIdsForRecovery(
      threadsRef.current,
      activeTurnIdsRef.current,
      detailsRef.current,
      selectedId,
    )

    if (selectedId) void selectThread(selectedId, 'transport-recovery')
    await Promise.all(activeThreadIds.map(async (threadId) => {
      const thread = threadsRef.current.find((candidate) => candidate.id === threadId) ?? detailsRef.current[threadId]?.thread
      if (!thread) return
      const startedAt = performance.now()
      recordWorkspaceContextDiagnostic({
        level: 'info',
        event: 'thread.recovery.requested',
        threadId,
        method: 'thread/resume',
        context: {
          source: 'useHarness.recoverActiveThreadSubscriptions',
          selectedThreadId: selectedId,
          cwd: thread.cwd,
        },
      })
      try {
        const response = await resumeThreadWithRetry(() => appServer.resumeThread(resumeThreadRequest(threadId, thread.cwd)))
        await applyResumedThread(threadId, response, false)
        recordWorkspaceContextDiagnostic({
          level: 'info',
          event: 'thread.recovery.completed',
          threadId,
          method: 'thread/resume',
          context: {
            source: 'useHarness.recoverActiveThreadSubscriptions',
            selectedThreadId: selectedId,
            responseCwd: response.cwd ?? response.thread.cwd,
            durationMs: Math.round(performance.now() - startedAt),
          },
        })
      } catch (error) {
        recordWorkspaceContextDiagnostic({
          level: 'error',
          event: 'thread.recovery.failed',
          threadId,
          method: 'thread/resume',
          errorCode: diagnosticErrorCode(error),
          context: {
            source: 'useHarness.recoverActiveThreadSubscriptions',
            selectedThreadId: selectedId,
            durationMs: Math.round(performance.now() - startedAt),
          },
        })
      }
    }))
  }, [applyResumedThread, selectThread])

  const scheduleTransportRecovery = useCallback(() => {
    if (transportRecoveryTimerRef.current !== null) return
    transportRecoveryTimerRef.current = window.setTimeout(() => {
      transportRecoveryTimerRef.current = null
      void recoverActiveThreadSubscriptions()
    }, 100)
  }, [recoverActiveThreadSubscriptions])

  const openThread = useCallback(async (threadId: string) => {
    setViewMode('active')
    const activeThreads = await refreshThreads('active', '')
    if (activeThreads.some((thread) => thread.id === threadId)) {
      setViewMode('active')
    } else {
      setViewMode('archived')
      const archivedThreads = await refreshThreads('archived', '')
      if (!archivedThreads.some((thread) => thread.id === threadId)) {
        setViewMode('active')
        await refreshThreads('active', '')
        // Old sessions may be outside the loaded catalog page or current search.
        // Insert the exact target so the conversation view can display it.
        const { thread } = await appServer.readThread({ threadId, includeTurns: false })
        if (thread.id !== threadId) throw new Error('请求与返回会话不匹配')
        upsertThread(thread)
      }
    }
    await selectThread(threadId, 'open-thread')
  }, [refreshThreads, selectThread, setViewMode, upsertThread])

  const forkThreadAtTurn = useCallback(async (turnId: string) => {
    const sourceThreadId = selectedThreadIdRef.current
    if (!sourceThreadId || forkingTurnId) return
    setForkingTurnId(turnId)
    try {
      const binding = await runtime.projectDocThreadBinding(sourceThreadId)
      const response = await appServer.forkThread(sourceThreadId, turnId)
      // Forked threads stay out of the state-DB catalog until their first
      // turn, so the fork's own thread/started refresh would otherwise drop
      // them from the list. Keep them locally until thread/list acknowledges.
      pendingCatalogThreadIdsRef.current.add(response.thread.id)
      upsertThread(response.thread)
      await mapThreadRoots([response.thread])
      if (binding) {
        try {
          await runtime.projectDocBindThread(response.thread.id, binding.projectId)
        } catch (error) {
          notify('分支会话已创建，但项目绑定失败；请在新会话中重新选择项目。', 'error', error, { threadId: response.thread.id })
          return
        }
      }
      await selectThread(response.thread.id, 'fork')
      notify('已创建分支会话。对话历史已复制，代码文件仍与来源会话共用同一工作目录。')
    } catch (error) {
      notify('无法创建分支会话', 'error', error, { threadId: sourceThreadId })
    } finally {
      setForkingTurnId(null)
    }
  }, [forkingTurnId, mapThreadRoots, notify, selectThread, upsertThread])

  const loadOlderTurns = useCallback(async () => {
    const threadId = selectedThreadIdRef.current
    const cursor = threadId ? details[threadId]?.nextTurnsCursor : null
    if (!threadId || !cursor || busy.olderTurns) return

    setBusy((current) => ({ ...current, olderTurns: true }))
    try {
      const response = await appServer.listConversationTurns({
        threadId,
        cursor,
        limit: 5,
        sortDirection: 'desc',
        itemsView: 'full',
      })
      if (selectedThreadIdRef.current !== threadId) return
      updateDetail(threadId, (detail) => prependOlderTurns(detail, response))
    } catch (error) {
      notify('无法加载更早消息', 'error', error, { threadId })
    } finally {
      setBusy((current) => ({ ...current, olderTurns: false }))
    }
  }, [busy.olderTurns, details, notify, updateDetail])

  const chooseWorkspace = useCallback(async (path?: string) => {
    try {
      const workspace = path ? await runtime.registerWorkspace(path) : await runtime.chooseWorkspace()
      if (!workspace) return null
      setWorkspaces((current) => [workspace, ...current.filter((item) => item.root !== workspace.root)])
      updateNavigation((current) => ({ ...current, hiddenWorkspaceRoots: current.hiddenWorkspaceRoots.filter((root) => root !== workspace.root) }))
      setSelectedWorkspaceRoot(workspace.root)
      rememberNextThreadCwd(workspace.checkoutRoot)
      notify(`已添加 ${workspace.name}`)
      await refreshThreads()
      return workspace
    } catch (error) {
      notify('操作未完成，请查看详情后重试。', 'error', error)
      return null
    }
  }, [notify, refreshThreads, rememberNextThreadCwd, updateNavigation])

  const removeWorkspace = useCallback((root: string) => {
    updateNavigation((current) => ({
      ...current,
      hiddenWorkspaceRoots: [...new Set([...current.hiddenWorkspaceRoots, root])],
      pinnedWorkspaceRoots: current.pinnedWorkspaceRoots.filter((item) => item !== root),
    }))
    const fallback = workspaces.find((workspace) => workspace.root !== root) ?? null
    setSelectedWorkspaceRoot((current) => current === root ? fallback?.root ?? null : current)
    const nextCwd = nextThreadCwdRef.current
    if (nextCwd === root || workspaceCatalog.some((workspace) => workspace.root === root && workspace.checkoutRoot === nextCwd)
      || Object.entries(threadGitCwds).some(([id, cwd]) => cwd === nextCwd && threadRoots[id] === root)) {
      rememberNextThreadCwd(fallback?.checkoutRoot ?? null)
    }
  }, [updateNavigation, workspaces, workspaceCatalog, threadGitCwds, threadRoots, rememberNextThreadCwd])

  const selectWorkspaceRoot = useCallback((workspaceRoot: string) => {
    setSelectedWorkspaceRoot(workspaceRoot)
    const workspace = workspaces.find((candidate) => candidate.root === workspaceRoot)
    rememberNextThreadCwd(workspace?.checkoutRoot ?? workspaceRoot)
    recordWorkspaceContextDiagnostic({
      level: 'info',
      event: 'workspace.selection.changed',
      context: {
        source: 'sidebar',
        selectedWorkspaceRoot: workspaceRoot,
        nextThreadCwd: workspace?.checkoutRoot ?? workspaceRoot,
      },
    })
  }, [rememberNextThreadCwd, workspaces])

  const startNewThread = useCallback(async (sessionStartSource: 'clear' | undefined, operation: '创建' | '重置', explicitCwd?: string, agent?: AgentMember, options?: ConversationStartOptions) => {
    const automatic = !explicitCwd && !sessionStartSource
    const workspaceRoot = explicitCwd ?? (sessionStartSource ? threadsRef.current.find((thread) => thread.id === selectedThreadIdRef.current)?.cwd : undefined)
    const previousThread = threadsRef.current.find((thread) => thread.id === selectedThreadIdRef.current)
    recordWorkspaceContextDiagnostic({
      level: 'info',
      event: 'thread.create.requested',
      method: 'thread/start',
      context: {
        source: 'create',
        previousThreadId: selectedThreadIdRef.current,
        previousThreadCwd: previousThread?.cwd ?? null,
        nextThreadCwd: workspaceRoot,
        sessionStartSource: sessionStartSource ?? null,
      },
    })
    setBusy((current) => ({ ...current, createThread: true }))
    try {
      const yolo = yoloModeSettings(true)
      const cwd = workspaceRoot ?? await runtime.routerWorkspaceDirectory()
      const response: StartThreadResponse = await appServer.startThread({
        cwd, runtimeWorkspaceRoots: [cwd],
        approvalPolicy: yolo.approvalPolicy,
        approvalsReviewer: yolo.approvalsReviewer,
        sandbox: yolo.sandboxMode,
        ...(sessionStartSource ? { sessionStartSource } : {}),
        ...(agent ? {
          ...(options?.yolo ? {} : {
            approvalPolicy: 'on-request' as const, approvalsReviewer: 'user' as const,
            sandbox: agent.chatWrite !== true ? 'read-only' as const : 'workspace-write' as const,
          }),
          ...(agent.model ? { model: agent.model } : {}),
          ...(agent.effort ? { config: { model_reasoning_effort: agent.effort } } : {}),
        } : {}),
      })
      await setAutomaticWorkspace(response.thread.id, automatic)
      const previousThreadId = selectedThreadIdRef.current
      setViewMode('active')
      unstartedDraftThreadIdsRef.current.add(response.thread.id)
      draftInitialCwdsRef.current.set(response.thread.id, response.thread.cwd)
      upsertThread(response.thread)
      void mapThreadRoots([response.thread])
      selectedThreadIdRef.current = response.thread.id
      setSelectedThreadId(response.thread.id)
      rememberNextThreadCwd(response.thread.cwd)
      recordWorkspaceContextDiagnostic({
        level: 'info',
        event: 'thread.create.completed',
        threadId: response.thread.id,
        method: 'thread/start',
        context: {
          source: 'create',
          requestedCwd: workspaceRoot,
          selectedCwd: response.thread.cwd,
        },
      })
      if (previousThreadId !== response.thread.id) discardEmptyDraftThread(previousThreadId)
      void runtime.setAppState('selectedThreadId', response.thread.id).catch(() => undefined)
      markThreadRead(response.thread.id)
      // Do not call `thread/resume` here. A newly started, empty thread has no
      // persisted rollout yet, and App Server correctly rejects that request.
      const detail = startedThreadDetail(response)
      // A workbench launch can send before React commits the new selected thread.
      if (agent) {
        threadsRef.current = [response.thread, ...threadsRef.current.filter(t => t.id !== response.thread.id)]
        detailsRef.current = { ...detailsRef.current, [response.thread.id]: detail }
      }
      setDetails(current => ({ ...current, [response.thread.id]: detail }))
      return response.thread.id
    } catch (error) {
      notify(`无法${operation}会话`, 'error', error)
    } finally {
      setBusy((current) => ({ ...current, createThread: false }))
    }
  }, [discardEmptyDraftThread, mapThreadRoots, markThreadRead, notify, rememberNextThreadCwd, setAutomaticWorkspace, setViewMode, upsertThread])

  const createThread = useCallback(async (cwd?: string, agent?: AgentMember, options?: ConversationStartOptions) => {
    return startNewThread(undefined, '创建', cwd, agent, options)
  }, [startNewThread])

  // 路由会话固定在 Harness 专用目录；原生层据此注册会话工具和固定指令。
  const createRelayThread = useCallback(async () => {
    let cwd: string
    try { cwd = await runtime.relayWorkspaceDirectory() }
    catch (error) { notify('无法创建路由会话', 'error', error); return undefined }
    return startNewThread(undefined, '创建', cwd)
  }, [notify, startNewThread])

  const resetThread = useCallback(async () => {
    const threadId = selectedThreadIdRef.current
    if (!threadId) return
    if (activeTurnIdsRef.current[threadId]) {
      notify('请先停止或等待当前回合结束，再重置会话。', 'warning')
      return
    }
    await startNewThread('clear', '重置')
  }, [notify, startNewThread])

  const applyThreadWorkspace = useCallback(async (threadId: string, checkoutRoot: string, general = false) => {
    const currentThread = threadsRef.current.find((thread) => thread.id === threadId)
    if (!currentThread) return false
    if (submittingThreadsRef.current.has(threadId)) return false
    if (!checkoutRoot && unstartedDraftThreadIdsRef.current.has(threadId)) { await setAutomaticWorkspace(threadId, true); return true }
    if (!checkoutRoot) return false
    if (currentThread.cwd === checkoutRoot) { await setAutomaticWorkspace(threadId, false); return true }
    if (activeTurnIdsRef.current[threadId]) {
      notify('请先停止或等待当前轮完成，再切换工作目录。', 'warning')
      return false
    }
    setBusy((current) => ({ ...current, threadWorkspace: true }))
    try {
      const generalDirectory = general ? await runtime.routerGeneralDirectory() : null
      if (general && generalDirectory !== checkoutRoot) throw new Error('通用会话目录已变化，请重试')
      const mapped = general ? {} : await runtime.mapThreadWorkspaces([checkoutRoot])
      const workspace = general ? { root: checkoutRoot, checkoutRoot, branch: null, sha: null } : mapped[checkoutRoot]
      if (!workspace) throw new Error('所选目录不是可用的 Git checkout。')
      const nextCwd = workspace.checkoutRoot
      const detail = detailsRef.current[threadId]
      recordWorkspaceContextDiagnostic({
        level: 'info',
        event: 'thread.workspace-change.requested',
        threadId,
        method: 'thread/settings/update',
        context: {
          source: 'useHarness.changeThreadWorkspace',
          trigger: 'workspace-picker',
          selectedThreadId: selectedThreadIdRef.current,
          currentThreadCwd: currentThread.cwd,
          detailCwd: detail?.thread.cwd ?? null,
          requestedCwd: nextCwd,
          selectedCheckoutRoot: checkoutRoot,
        },
      })
      const overrides = threadPermissionOverrides(detail, currentThread.cwd, nextCwd)
      await appServer.updateThreadSettings({ threadId, cwd: nextCwd, ...overrides })
      await setAutomaticWorkspace(threadId, false)
      await appServer.updateThreadMetadata({
        threadId,
        gitInfo: { branch: workspace.branch, sha: workspace.sha },
      }).catch(() => undefined)
      setThreadRoots((current) => ({ ...current, [threadId]: workspace.root }))
      setThreadGitCwds((current) => ({ ...current, [threadId]: nextCwd }))
      setSelectedWorkspaceRoot(workspace.root)
      rememberNextThreadCwd(nextCwd)
      updateThread(threadId, (thread) => ({
        ...thread,
        cwd: nextCwd,
        gitInfo: { ...thread.gitInfo, branch: workspace.branch, sha: workspace.sha },
      }))
      updateDetail(threadId, (detail) => ({
        ...detail,
        thread: {
          ...detail.thread,
          cwd: nextCwd,
          gitInfo: { ...detail.thread.gitInfo, branch: workspace.branch, sha: workspace.sha },
        },
        runtimeWorkspaceRoots: [nextCwd],
        sandbox: rebaseSandboxPolicy(detail.sandbox, currentThread.cwd, nextCwd),
      }))
      recordWorkspaceContextDiagnostic({
        level: 'info',
        event: 'thread.workspace-change.completed',
        threadId,
        method: 'thread/settings/update',
        context: {
          source: 'useHarness.changeThreadWorkspace',
          trigger: 'workspace-picker',
          selectedThreadId: selectedThreadIdRef.current,
          previousCwd: currentThread.cwd,
          nextCwd,
        },
      })
      return true
    } catch (error) {
      notify('无法切换工作区', 'error', error, { threadId })
      return false
    } finally {
      setBusy((current) => ({ ...current, threadWorkspace: false }))
    }
  }, [notify, rememberNextThreadCwd, setAutomaticWorkspace, updateDetail, updateThread])

  const changeThreadWorkspace = useCallback(async (threadId: string, checkoutRoot: string) => {
    await applyThreadWorkspace(threadId, checkoutRoot)
  }, [applyThreadWorkspace])

  const correctRouteWorkspace = useCallback(async (threadId: string, actual: string | null) => {
    const thread = threadsRef.current.find(t => t.id === threadId)
    if (!thread || viewMode === 'archived' || activeTurnIdsRef.current[threadId] || submittingThreadsRef.current.has(threadId)) throw new Error('请先停止或等待当前轮完成，再切换工作区')
    const record = await readRouteRecord(threadId)
    if (!record || (actual !== null && !record.candidates.some(c => c.root === actual))) throw new Error('路由记录或目标工作区不可用')
    const target = actual === null ? await runtime.routerGeneralDirectory() : workspaces.find(w => w.root === actual)?.checkoutRoot
    if (!target) throw new Error('目标工作区已移除，请手动选择工作区')
    await giveRouteFeedback(threadId, false, actual)
    // Recheck inside applyThreadWorkspace after asynchronous feedback writes.
    if (!await applyThreadWorkspace(threadId, target, actual === null)) throw new Error('反馈已保存，工作区切换未完成，请检查当前会话')
  }, [applyThreadWorkspace, giveRouteFeedback, workspaces, viewMode])

  const setActiveTurn = useCallback((threadId: string, turnId: string, owned: boolean) => {
    setThreadStarting(threadId, false)
    commitTurnOwnership(activateTurn({
      activeTurnIds: activeTurnIdsRef.current,
      ownedActiveThreads: ownedActiveThreadsRef.current,
    }, threadId, turnId, owned))
    updateDetail(threadId, (detail) => ({ ...detail, activeTurnId: turnId, foreignActive: !owned }))
    updateThread(threadId, (thread) => touchThreadActivity({ ...thread, status: { type: 'active', activeFlags: [] } }))
    persistBadge(threadId, 'working')
  }, [commitTurnOwnership, persistBadge, setThreadStarting, updateDetail, updateThread])

  const generateConversationTitle = useCallback(async (threadId: string, cwd: string, userText: string): Promise<string | null> => {
    const projects = createProjectDocService()
    const project = userText.trim() ? await readTitleProject(projects, threadId).catch(() => null) : null
    const prompt = threadTitlePrompt(userText, project)
    if (!prompt) {
      recordTitleDiagnostic({
        level: 'info',
        event: 'generation.skipped',
        threadId,
        stage: 'preflight',
        reason: 'empty_user_input',
        trigger: 'first-user-input',
      })
      return null
    }
    if (attemptedTitleThreadsRef.current.has(threadId)) {
      recordTitleDiagnostic({
        level: 'info',
        event: 'generation.skipped',
        threadId,
        stage: 'preflight',
        reason: generatingTitlesRef.current.has(threadId) ? 'in_flight' : 'already_attempted',
        trigger: 'first-user-input',
      })
      return null
    }

    attemptedTitleThreadsRef.current.add(threadId)
    generatingTitlesRef.current.add(threadId)
    const attemptId = newClientId()
    const settings = threadTitleGenerationRef.current
    const startedAt = performance.now()
    recordTitleDiagnostic({
      level: 'info',
      event: 'generation.started',
      threadId,
      attemptId,
      stage: 'thread/start',
      trigger: 'first-user-input',
      model: settings.model,
      effort: settings.effort,
      sourceChars: userText.length,
    })

    let generatorThreadId: string | null = null
    let stage = 'thread/start'
    try {
      const source = await titleMessageContext(userText, reference => runtime.seatalkTitleContext(reference))
      const titlePrompt = threadTitlePrompt(source.userText, project, source.messageContext)!
      const response: StartThreadResponse = await appServer.startThread({
        cwd,
        runtimeWorkspaceRoots: [cwd],
        model: settings.model,
        approvalPolicy: 'never',
        sandbox: 'read-only',
        developerInstructions: projectTitleInstructions(settings.prompt, project),
        ephemeral: true,
        config: EPHEMERAL_THREAD_DISABLED_CONFIG,
      })
      generatorThreadId = response.thread.id
      const result = new Promise<string | null>((resolve) => {
        titleGeneratorResolversRef.current.set(response.thread.id, resolve)
      })
      titleGeneratorsRef.current.set(response.thread.id, {
        targetThreadId: threadId,
        project,
        attemptId,
        text: '',
        startedAt,
      })
      recordTitleDiagnostic({
        level: 'info',
        event: 'generator.started',
        method: 'thread/start',
        threadId,
        generatorThreadId,
        attemptId,
        stage,
        model: settings.model,
        effort: settings.effort,
      })

      stage = 'turn/start'
      await appServer.startTurn({
        threadId: response.thread.id,
        clientUserMessageId: newClientId(),
        input: [textInput(titlePrompt)],
        cwd,
        runtimeWorkspaceRoots: [cwd],
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
        effort: settings.effort,
        turnTrigger: 'thread-title',
      })
      recordTitleDiagnostic({
        level: 'info',
        event: 'generator.turn_started',
        method: 'turn/start',
        threadId,
        generatorThreadId,
        attemptId,
        stage,
        model: settings.model,
        effort: settings.effort,
      })
      return await finishProjectTitle(projects, project, await result)
    } catch (error) {
      if (generatorThreadId) {
        titleGeneratorsRef.current.delete(generatorThreadId)
        titleGeneratorResolversRef.current.delete(generatorThreadId)
      }
      generatingTitlesRef.current.delete(threadId)
      recordTitleDiagnostic({
        level: 'error',
        event: 'generation.failed',
        method: stage,
        threadId,
        generatorThreadId: generatorThreadId ?? undefined,
        attemptId,
        stage,
        trigger: 'first-user-input',
        model: settings.model,
        effort: settings.effort,
        errorCode: diagnosticErrorCode(error),
        durationMs: Math.round(performance.now() - startedAt),
      })
      return null
    }
  }, [])

  const maybeGenerateThreadTitle = useCallback(async (threadId: string, userText: string) => {
    const thread = threadsRef.current.find((candidate) => candidate.id === threadId)
    if (!thread) {
      recordTitleDiagnostic({
        level: 'info', event: 'generation.skipped', threadId, stage: 'preflight',
        reason: 'thread_not_found', trigger: 'first-user-input',
      })
      return
    }
    if (thread.name?.trim()) {
      recordTitleDiagnostic({
        level: 'info', event: 'generation.skipped', threadId, stage: 'preflight',
        reason: 'already_named', trigger: 'first-user-input',
      })
      return
    }
    const title = await generateConversationTitle(threadId, thread.cwd, userText)
    if (!title) return
    const target = threadsRef.current.find((candidate) => candidate.id === threadId)
    if (!target || target.name?.trim()) return
    const nameSetStartedAt = performance.now()
    try {
      await appServer.renameThread(target.id, title)
      updateThread(target.id, (current) => current.name?.trim() ? current : { ...current, name: title })
      updateDetail(target.id, (detail) => detail.thread.name?.trim()
        ? detail
        : { ...detail, thread: { ...detail.thread, name: title } })
      recordTitleDiagnostic({
        level: 'info', event: 'name_set.completed', method: 'thread/name/set',
        threadId: target.id, stage: 'thread/name/set', accepted: true,
        durationMs: Math.round(performance.now() - nameSetStartedAt),
      })
    } catch (error) {
      recordTitleDiagnostic({
        level: 'error', event: 'name_set.failed', method: 'thread/name/set',
        threadId: target.id, stage: 'thread/name/set', errorCode: diagnosticErrorCode(error),
        durationMs: Math.round(performance.now() - nameSetStartedAt),
      })
    }
  }, [generateConversationTitle, updateDetail, updateThread])

  // --- Recap: mirror the Codex CLI's "Conversation recap" state machine. ---
  const RECAP_DELAY_MS = 3 * 60_000
  const RECAP_MIN_COMPLETED_TURNS = 3
  const RECAP_MIN_TURNS_BETWEEN = 2
  const RECAP_HISTORY_MAX_USER_TURNS = 8

  const cancelRecapTimer = useCallback(() => {
    if (recapTimerRef.current !== null) {
      window.clearTimeout(recapTimerRef.current)
      recapTimerRef.current = null
    }
  }, [])

  const collectRecapHistory = useCallback((threadId: string): RecapHistoryMessage[] => {
    const detail = detailsRef.current[threadId]
    if (!detail) return []
    const turns = groupTranscriptTurns(detail.items, detail.turns)
    return recapHistoryText(turns, RECAP_HISTORY_MAX_USER_TURNS)
  }, [])

  const maybeGenerateRecap = useCallback(async (threadId: string) => {
    const thread = threadsRef.current.find((candidate) => candidate.id === threadId)
    if (!thread || thread.ephemeral) return
    if (activeTurnIdsRef.current[threadId]) return
    if (recapInFlightThreadRef.current) return
    const history = collectRecapHistory(threadId)
    if (history.length === 0) return

    recapInFlightThreadRef.current = threadId
    const settings = recapGenerationRef.current
    const attemptId = newClientId()
    const startedAt = performance.now()
    recordRecapDiagnostic({
      level: 'info',
      event: 'recap.started',
      threadId,
      attemptId,
      stage: 'thread/start',
      trigger: 'automatic',
      model: settings.model,
      effort: settings.effort,
    })

    let generatorThreadId: string | null = null
    let stage = 'thread/start'
    try {
      const response: StartThreadResponse = await appServer.startThread({
        cwd: thread.cwd,
        runtimeWorkspaceRoots: [thread.cwd],
        model: settings.model,
        approvalPolicy: 'never',
        sandbox: 'read-only',
        developerInstructions: settings.prompt,
        ephemeral: true,
        config: EPHEMERAL_THREAD_DISABLED_CONFIG,
      })
      generatorThreadId = response.thread.id
      recapGeneratorsRef.current.set(response.thread.id, {
        targetThreadId: threadId,
        attemptId,
        text: '',
        startedAt,
      })
      stage = 'turn/start'
      await appServer.startTurn({
        threadId: response.thread.id,
        clientUserMessageId: newClientId(),
        input: [textInput(recapPrompt(settings.prompt, history))],
        cwd: thread.cwd,
        runtimeWorkspaceRoots: [thread.cwd],
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
        effort: settings.effort,
        turnTrigger: 'recap',
      })
    } catch (error) {
      if (generatorThreadId) recapGeneratorsRef.current.delete(generatorThreadId)
      recapInFlightThreadRef.current = null
      recordRecapDiagnostic({
        level: 'error',
        event: 'recap.failed',
        method: stage,
        threadId,
        generatorThreadId: generatorThreadId ?? undefined,
        attemptId,
        stage,
        trigger: 'automatic',
        model: settings.model,
        effort: settings.effort,
        errorCode: diagnosticErrorCode(error),
        durationMs: Math.round(performance.now() - startedAt),
      })
    }
  }, [collectRecapHistory])

  const scheduleRecapCheck = useCallback((threadId: string) => {
    cancelRecapTimer()
    const unfocusedSince = recapUnfocusedSinceRef.current
    const lastTurnFinishedAt = recapLastTurnFinishedAtRef.current
    if (unfocusedSince === null || lastTurnFinishedAt === null) return
    if (recapCompletedTurnsRef.current < RECAP_MIN_COMPLETED_TURNS) return
    const lastRecapped = recapLastRecappedCountRef.current
    if (lastRecapped !== null && recapCompletedTurnsRef.current - lastRecapped < RECAP_MIN_TURNS_BETWEEN) return
    const deadline = Math.max(unfocusedSince, lastTurnFinishedAt) + RECAP_DELAY_MS
    const delay = Math.max(0, deadline - Date.now())
    recapTimerRef.current = window.setTimeout(() => {
      recapTimerRef.current = null
      // Mirror the CLI: only recap the thread the user is actually looking at.
      if (selectedThreadIdRef.current !== threadId) return
      void maybeGenerateRecap(threadId)
    }, delay)
  }, [cancelRecapTimer, maybeGenerateRecap])

  const noteRecapTurnFinished = useCallback((threadId: string) => {
    recapCompletedTurnsRef.current += 1
    recapLastTurnFinishedAtRef.current = Date.now()
    if (selectedThreadIdRef.current === threadId) scheduleRecapCheck(threadId)
  }, [scheduleRecapCheck])

  const handleRecapFocusGained = useCallback(() => {
    recapUnfocusedSinceRef.current = null
    cancelRecapTimer()
  }, [cancelRecapTimer])

  const handleRecapFocusLost = useCallback((threadId: string | null) => {
    if (recapUnfocusedSinceRef.current === null) recapUnfocusedSinceRef.current = Date.now()
    if (threadId) scheduleRecapCheck(threadId)
  }, [scheduleRecapCheck])

  useEffect(() => {
    let cancelled = false
    const unlisteners: Array<() => void> = []
    const attach = async () => {
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      const currentWindow = getCurrentWindow()
      const unlistenBlur = await currentWindow.listen('tauri://blur', () => {
        handleRecapFocusLost(selectedThreadIdRef.current)
      })
      const unlistenFocus = await currentWindow.listen('tauri://focus', () => {
        handleRecapFocusGained()
      })
      if (cancelled) {
        unlistenBlur()
        unlistenFocus()
        return
      }
      unlisteners.push(unlistenBlur, unlistenFocus)
    }
    void attach()
    return () => {
      cancelled = true
      for (const unlisten of unlisteners) unlisten()
      cancelRecapTimer()
    }
  }, [cancelRecapTimer, handleRecapFocusGained, handleRecapFocusLost])

  const prepareRoutedDraft = useCallback(async (threadId: string, record: RouteRecord) => {
    const candidate = record.candidates.find((item) => item.root === record.choice?.primary)
    const current = threadsRef.current.find((thread) => thread.id === threadId)
    if (!current || !unstartedDraftThreadIdsRef.current.has(threadId)) throw new Error('待路由会话已不可用，请重新创建会话')
    const cwd = candidate?.checkoutRoot ?? await runtime.routerGeneralDirectory()
    threadsRef.current = threadsRef.current.map((thread) => thread.id === threadId ? { ...thread, cwd } : thread)
    const detail = detailsRef.current[threadId]
    if (detail) detailsRef.current = { ...detailsRef.current, [threadId]: { ...detail, thread: { ...detail.thread, cwd } } }
    setThreads(threadsRef.current)
    setDetails(detailsRef.current)
  }, [])

  const recreateDraftThreadForSelectedCwd = useCallback(async (threadId: string) => {
    if (!unstartedDraftThreadIdsRef.current.has(threadId)) return threadId
    const thread = threadsRef.current.find((candidate) => candidate.id === threadId)
    const initialCwd = draftInitialCwdsRef.current.get(threadId)
    const unloadedSettings = unloadedDraftSettingsRef.current.get(threadId)
    if (!thread || (!unloadedSettings && !shouldRecreateDraftThread(initialCwd, thread.cwd))) return threadId

    const previousDetail = detailsRef.current[threadId]
    const detail = previousDetail && unloadedSettings
      ? { ...previousDetail, threadSettings: { ...previousDetail.threadSettings, ...unloadedSettings } }
      : previousDetail
    const binding = await runtime.projectDocThreadBinding(threadId)
    const response = await appServer.startThread(draftThreadStartRequest(thread.cwd, detail))
    const replacementId = response.thread.id
    try {
      if (detail?.threadSettings?.effort) {
        await appServer.updateThreadSettings({ threadId: replacementId, effort: detail.threadSettings.effort })
      }
      if (binding) {
        await runtime.projectDocBindThread(replacementId, binding.projectId)
        migratedDraftProjectsRef.current.add(replacementId)
      }
    } catch (error) {
      await appServer.deleteThread(replacementId).catch(() => undefined)
      throw error
    }

    // Keep the mounted composer and its pending draft across the thread-id change.
    for (const listener of draftReplacementListenersRef.current) listener(threadId, replacementId)
    submittingThreadsRef.current.add(replacementId)
    setSubmissionPhases((current) => ({ ...current, [replacementId]: current[threadId] }))
    draftOriginsRef.current = { ...draftOriginsRef.current, [replacementId]: draftOriginsRef.current[threadId] ?? threadId }
    setDraftOrigins(draftOriginsRef.current)
    const replacementDetail = startedThreadDetail(response)
    if (detail?.threadSettings) replacementDetail.threadSettings = detail.threadSettings
    const nextThreads = [response.thread, ...threadsRef.current.filter((candidate) => candidate.id !== threadId && candidate.id !== replacementId)]
    const nextDetails = { ...detailsRef.current, [replacementId]: replacementDetail }
    delete nextDetails[threadId]
    threadsRef.current = nextThreads
    detailsRef.current = nextDetails
    setThreads(nextThreads)
    setDetails(nextDetails)
    setThreadRoots((current) => {
      const next = { ...current }
      delete next[threadId]
      return next
    })
    setThreadGitCwds((current) => {
      const next = { ...current }
      delete next[threadId]
      return next
    })
    unstartedDraftThreadIdsRef.current.delete(threadId)
    draftContentThreadIdsRef.current.delete(threadId)
    draftInitialCwdsRef.current.delete(threadId)
    unloadedDraftSettingsRef.current.delete(threadId)
    unstartedDraftThreadIdsRef.current.add(replacementId)
    draftInitialCwdsRef.current.set(replacementId, response.thread.cwd)
    if (selectedThreadIdRef.current === threadId) {
      selectedThreadIdRef.current = replacementId
      setSelectedThreadId(replacementId)
      rememberNextThreadCwd(response.thread.cwd)
      void runtime.setAppState('selectedThreadId', replacementId).catch(() => undefined)
    }
    void mapThreadRoots([response.thread])
    void appServer.deleteThread(threadId).catch(() => undefined)
    recordWorkspaceContextDiagnostic({
      level: 'info',
      event: 'thread.draft-recreated',
      threadId: replacementId,
      method: 'thread/start',
      context: {
        source: 'useHarness.recreateDraftThreadForSelectedCwd',
        replacedThreadId: threadId,
        initialCwd: initialCwd ?? null,
        selectedCwd: response.thread.cwd,
      },
    })
    return replacementId
  }, [mapThreadRoots, rememberNextThreadCwd])

  const createAssistantThread = useCallback((developerInstructions: string) => {
    if (assistantThreadRef.current) return Promise.resolve(assistantThreadRef.current)
    if (assistantStartRef.current) return assistantStartRef.current
    const start = (async () => {
      const cwd = await runtime.assistantWorkspaceDirectory()
      const yolo = yoloModeSettings(true)
      const savedId = await runtime.getAppState('assistantThreadId')
      if (savedId) {
        try {
          const { thread } = await appServer.readThread({ threadId: savedId, includeTurns: false })
          if (thread.harnessAssistant) {
            const response = await appServer.resumeThread({
              ...resumeThreadRequest(savedId, cwd), developerInstructions,
              approvalPolicy: yolo.approvalPolicy, approvalsReviewer: yolo.approvalsReviewer, sandbox: yolo.sandboxMode,
            })
            assistantThreadRef.current = savedId
            await applyResumedThread(savedId, response)
            return savedId
          }
        } catch (error) {
          if (!isMissingRollout(error) && !isArchivedThreadError(error)) throw error
        }
      }
      const response = await appServer.startThread({
        cwd, runtimeWorkspaceRoots: [cwd], developerInstructions,
        approvalPolicy: yolo.approvalPolicy, approvalsReviewer: yolo.approvalsReviewer, sandbox: yolo.sandboxMode,
        config: { project_doc_max_bytes: 0 },
      })
      const id = response.thread.id
      const detail = startedThreadDetail(response)
      assistantThreadRef.current = id
      detailsRef.current = { ...detailsRef.current, [id]: detail }
      setDetails(current => ({ ...current, [id]: detail }))
      void runtime.setAppState('assistantThreadId', id).catch(error => notify('助理会话已打开，但无法保存恢复记录。', 'warning', error))
      return id
    })().finally(() => { assistantStartRef.current = null })
    assistantStartRef.current = start
    return start
  }, [applyResumedThread, notify])

  const startTurn = useCallback(async (
    threadId: string,
    text: string | null,
    inputs?: UserInput[],
    trigger?: CodexTurnTrigger,
    references: MessageReference[] = [],
    route?: RouteRecord,
  ) => {
    const firstSubmission = unstartedDraftThreadIdsRef.current.has(threadId) || pendingCatalogThreadIdsRef.current.has(threadId)
    if (firstSubmission) {
      // Invalidate queries issued before submission, even if no newer query exists yet.
      ++threadListRequestRef.current
      pendingCatalogThreadIdsRef.current.add(threadId)
    }
    unstartedDraftThreadIdsRef.current.delete(threadId)
    draftContentThreadIdsRef.current.delete(threadId)
    draftInitialCwdsRef.current.delete(threadId)
    unloadedDraftSettingsRef.current.delete(threadId)
    locallyStartingRef.current.add(threadId)
    setThreadStarting(threadId, true)
    try {
      const detail = detailsRef.current[threadId]
      const thread = threadsRef.current.find((candidate) => candidate.id === threadId) ?? detail?.thread
      const clientId = newClientId()
      await saveMessageReferences(clientId, inputs ?? [], references)
      const request = turnStartRequest(
        threadId,
        clientId,
        inputs ?? (text ? [textInput(text)] : []),
        thread,
        detail,
        assistantThreadRef.current === threadId ? 'harness-assistant' : trigger,
      )
      const requestCwd = typeof request.cwd === 'string' ? request.cwd : null
      const requestRuntimeWorkspaceRoots = Array.isArray(request.runtimeWorkspaceRoots)
        ? request.runtimeWorkspaceRoots.filter((root): root is string => typeof root === 'string')
        : null
      recordWorkspaceContextDiagnostic({
        level: 'info',
        event: 'turn.context.before-start',
        threadId,
        method: 'turn/start',
        context: {
          source: 'useHarness.startTurn',
          selectedThreadId: selectedThreadIdRef.current,
          selectedThreadMatches: selectedThreadIdRef.current === threadId,
          threadCwd: thread?.cwd ?? null,
          detailCwd: detail?.thread.cwd ?? null,
          threadDetailCwdMatches: thread && detail ? thread.cwd === detail.thread.cwd : null,
          detailRuntimeWorkspaceRoots: detail?.runtimeWorkspaceRoots ?? null,
          requestCwd,
          requestRuntimeWorkspaceRoots,
        },
      })
      const response = await appServer.startTurn(request)
      recordWorkspaceContextDiagnostic({
        level: 'info',
        event: 'turn.context.accepted',
        threadId,
        method: 'turn/start',
        context: {
          source: 'useHarness.startTurn',
          requestCwd,
          requestRuntimeWorkspaceRoots,
          turnId: response.turn.id,
        },
      })
      if (migratedDraftProjectsRef.current.has(threadId)) {
        try { await runtime.projectDocLockThreadBinding(threadId); migratedDraftProjectsRef.current.delete(threadId) }
        catch (error) { notify('消息已发送，但项目绑定尚未锁定', 'warning', error, { threadId }) }
      }
      if (route) {
        try {
          const saved = await updateRouteRecord(route.id, (latest) => ({ ...latest, status: 'started', sourceMessageId: clientId, sourceTurnId: response.turn.id }))
          setRouteRecords((current) => ({ ...current, [threadId]: saved }))
        } catch (error) { notify('消息已发送，但路由记录更新失败', 'warning', error, { threadId }) }
      } else if (!trigger && assistantThreadRef.current !== threadId && inputs?.length) await completeRouteFeedbackOnSend(threadId, clientId)
      if (!completedTurnIdsRef.current.delete(response.turn.id)) setActiveTurn(threadId, response.turn.id, true)
      if (firstSubmission) {
        // A refresh failure must not turn an accepted message into a send failure.
        void refreshThreads().catch((error) => {
          notify('消息已发送，但会话列表暂未更新。', 'warning', error, { threadId })
        })
      }
      return response.turn.id
    } finally {
      locallyStartingRef.current.delete(threadId)
      setThreadStarting(threadId, false)
    }
  }, [completeRouteFeedbackOnSend, notify, refreshThreads, setActiveTurn, setThreadStarting])

  const sendMessage = useCallback(async (input: UserInput[], mode: 'interject' | 'queue', references: MessageReference[] = [], titleSource?: string, targetThreadId?: string) => {
    const threadId = targetThreadId ?? selectedThreadIdRef.current
    if (!threadId || input.length === 0) return
    const assistant = assistantThreadRef.current === threadId
    if (!assistant && targetThreadId && (viewModeRef.current !== 'active' || !threadsRef.current.some(thread => thread.id === threadId && thread.canAcceptDirectInput !== false))) throw new Error('目标会话已不可用，草稿已保留')
    if (submittingThreadsRef.current.has(threadId)) throw new Error('消息正在发送，请稍候')
    const text = input
      .filter((item): item is Extract<UserInput, { type: 'text' }> => item.type === 'text')
      .map((item) => item.text)
      .join('\n')
    const activeTurnId = activeTurnIdsRef.current[threadId]
    const shouldEvaluateTitle = !activeTurnId && (
      unstartedDraftThreadIdsRef.current.has(threadId)
      || isFirstUserTurn(detailsRef.current[threadId])
    )
    const owned = ownedActiveThreadsRef.current[threadId] === true
    if (activeTurnId && !owned) {
      notify('该会话正由其他客户端运行；请等待当前轮结束。', 'warning', undefined, { threadId })
      throw new Error('该会话正由其他客户端运行；请等待当前轮结束。')
    }
    submittingThreadsRef.current.add(threadId)
    setSubmissionPhase(threadId, 'sending')
    let startedThreadId = threadId
    try {
      if (!activeTurnId && assistant) {
        await startTurn(threadId, null, input, 'harness-assistant', references)
        return
      }
      if (!activeTurnId) {
        await pendingDraftSettingsRef.current.get(threadId)
        let record: RouteRecord | null = null
        const pending = automaticWorkspacesRef.current[threadId] ?? (await runtime.getAppState(pendingRouteKey(threadId)) === 'true')
        if (pending) {
          setSubmissionPhase(threadId, 'routing')
          const source = threadsRef.current.find((thread) => thread.id === threadId)
          if (!source) throw new Error('待路由会话不存在')
          record = await routeWorkspace(threadId, source.cwd, input, workspaces)
          await prepareRoutedDraft(threadId, record)
        }
        startedThreadId = await recreateDraftThreadForSelectedCwd(threadId)
        if (record) {
          record = { ...record, threadId: startedThreadId }
          await writeRouteRecord(record)
          await setAutomaticWorkspace(threadId, false)
          await setAutomaticWorkspace(startedThreadId, false)
          setRouteRecords((current) => ({ ...current, [startedThreadId]: record! }))
        }
        const previousRoute = record ?? await readRouteRecord(startedThreadId)
        const routedInput = previousRoute?.status === 'selected' && previousRoute.choice ? [...input, ...relatedWorkspaceInput(previousRoute.choice, previousRoute.candidates)] : input
        await startTurn(startedThreadId, null, routedInput, undefined, references, previousRoute?.status === 'selected' ? previousRoute : undefined)
        if (text.trim()) {
          updateThread(startedThreadId, (thread) => withInitialThreadPreview(thread, text))
          updateDetail(startedThreadId, (detail) => ({
            ...detail,
            thread: withInitialThreadPreview(detail.thread, text),
          }))
        }
        if (shouldEvaluateTitle) void maybeGenerateThreadTitle(startedThreadId, titleSource ?? text)
        return
      }

      const clientUserMessageId = newClientId()
      await saveMessageReferences(clientUserMessageId, input, references)
      await submitTrackedActiveInput({
        threadId,
        activeTurnId,
        clientUserMessageId,
        input,
        mode,
      })
      if (!assistant) await completeRouteFeedbackOnSend(threadId, clientUserMessageId)
      if (mode === 'queue') await loadQueue(threadId)
    } catch (error) {
      notify('无法发送消息', 'error', error, { threadId })
      throw error
    } finally {
      submittingThreadsRef.current.delete(threadId)
      setSubmissionPhase(threadId, null)
      if (startedThreadId !== threadId) {
        submittingThreadsRef.current.delete(startedThreadId)
        setSubmissionPhase(startedThreadId, null)
      }
    }
  }, [completeRouteFeedbackOnSend, loadQueue, maybeGenerateThreadTitle, notify, prepareRoutedDraft, recreateDraftThreadForSelectedCwd, setAutomaticWorkspace, setSubmissionPhase, startTurn, submitTrackedActiveInput, updateDetail, updateThread, workspaces])

  const prepareRemoteThread = useCallback(async (threadId: string): Promise<boolean> => {
    const response = await appServer.resumeThread(resumeThreadRequest(threadId, threadsRef.current.find((thread) => thread.id === threadId)?.cwd))
    await applyResumedThread(threadId, response)
    return !activeTurnIdsRef.current[threadId] || ownedActiveThreadsRef.current[threadId] === true
  }, [applyResumedThread])

  const sendRemoteMessage = useCallback(async (threadId: string, text: string) => {
    if (!text.trim()) throw new Error('消息不能为空');
    if (submittingThreadsRef.current.has(threadId)) throw new Error('该会话正在提交消息，请稍后再发');
    submittingThreadsRef.current.add(threadId)
    try {
      const response = await appServer.resumeThread(resumeThreadRequest(threadId, threadsRef.current.find((thread) => thread.id === threadId)?.cwd))
      await applyResumedThread(threadId, response)
      if (response.thread.canAcceptDirectInput === false) throw new Error('该会话不接受直接输入')
      if (response.thread.ephemeral) throw new Error('临时会话不接受远程输入')
      const activeTurnId = activeTurnIdsRef.current[threadId]
      if (activeTurnId && !ownedActiveThreadsRef.current[threadId]) throw new Error('该会话由其他客户端运行，请在持有会话的 Harness 中处理')
      if (!activeTurnId) await startTurn(threadId, text, undefined, 'seatalk')
      else {
        await submitActiveTurnInput(appServer, { threadId, activeTurnId, clientUserMessageId: newClientId(), input: [textInput(text)], mode: 'queue' })
        await loadQueue(threadId).catch(error => notify('手机消息已排队，但队列显示尚未刷新。', 'warning', error, { threadId }))
      }
    } finally { submittingThreadsRef.current.delete(threadId) }
  }, [applyResumedThread, loadQueue, notify, startTurn])

  const stopRemoteTurn = useCallback(async (threadId: string) => {
    const response = await appServer.resumeThread(resumeThreadRequest(threadId, threadsRef.current.find((thread) => thread.id === threadId)?.cwd))
    await applyResumedThread(threadId, response)
    const turnId = activeTurnIdsRef.current[threadId]
    if (!turnId) throw new Error('该会话当前没有运行中的轮次')
    if (!ownedActiveThreadsRef.current[threadId]) throw new Error('该会话由其他客户端运行')
    await appServer.interruptTurn(threadId, turnId)
  }, [applyResumedThread])

  const continueAfterFailure = useCallback(async () => {
    const threadId = selectedThreadIdRef.current
    if (!threadId || activeTurnIdsRef.current[threadId] || submittingThreadsRef.current.has(threadId)) return
    const thread = threadsRef.current.find((candidate) => candidate.id === threadId)
    const latestTurn = detailsRef.current[threadId]?.turns.at(-1)
    if (!latestTurn || latestTurn.status !== 'failed') return
    if (thread?.canAcceptDirectInput === false) {
      notify('当前会话不接受继续输入。', 'warning')
      return
    }
    submittingThreadsRef.current.add(threadId)
    setSubmissionPhase(threadId, 'sending')
    try {
      await startTurn(threadId, '继续', undefined, 'continue-after-failure')
    } catch (error) {
      notify('无法继续会话', 'error', error, { threadId })
    } finally {
      submittingThreadsRef.current.delete(threadId)
      setSubmissionPhase(threadId, null)
    }
  }, [notify, setSubmissionPhase, startTurn])

  const stopTurn = useCallback(async (targetThreadId?: string) => {
    const threadId = targetThreadId ?? selectedThreadIdRef.current
    if (!threadId) return
    const turnId = activeTurnIdsRef.current[threadId]
    if (!turnId || !ownedActiveThreadsRef.current[threadId]) return
    const clientIds = new Set([...trackedSteersRef.current].flatMap(([id, steer]) =>
      steer.threadId === threadId && steer.turnId === turnId && steer.pending ? [id] : []))
    if (clientIds.size > 0) pendingRestartRef.current.set(turnId, clientIds)
    setBusy((current) => ({ ...current, stop: true }))
    try {
      await appServer.interruptTurn(threadId, turnId)
    } catch (error) {
      pendingRestartRef.current.delete(turnId)
      notify('无法停止当前轮', 'error', error, { threadId })
    } finally {
      setBusy((current) => ({ ...current, stop: false }))
    }
  }, [notify])

  const interruptAgentThread = useCallback(async (threadId: string) => {
    const turnId = activeTurnIdsRef.current[threadId]
    if (!turnId) {
      notify('子 Agent 当前没有可停止的运行轮次。', 'warning')
      return
    }
    try {
      await appServer.interruptTurn(threadId, turnId)
    } catch (error) {
      notify('无法停止子 Agent', 'error', error, { threadId })
    }
  }, [notify])

  const editQueue = useCallback(async (queueId: string, text: string) => {
    const threadId = selectedThreadIdRef.current
    if (!threadId || !text.trim()) return
    try {
      await appServer.updateQueue(threadId, queueId, [textInput(text.trim())])
      await loadQueue(threadId)
    } catch (error) {
      notify('无法修改排队消息', 'error', error, { threadId })
    }
  }, [loadQueue, notify])

  const removeQueue = useCallback(async (queueId: string, targetThreadId?: string) => {
    const threadId = targetThreadId ?? selectedThreadIdRef.current
    if (!threadId) return
    try {
      await appServer.deleteQueue(threadId, queueId)
      setQueues((current) => ({ ...current, [threadId]: (current[threadId] ?? []).filter((item) => item.id !== queueId) }))
    } catch (error) {
      notify('无法撤回排队消息', 'error', error, { threadId })
    }
  }, [notify])

  const promoteQueue = useCallback(async (queue: QueuedSubmission, targetThreadId?: string) => {
    const threadId = targetThreadId ?? selectedThreadIdRef.current
    if (!threadId) return
    const activeTurnId = activeTurnIdsRef.current[threadId]
    if (!activeTurnId || !ownedActiveThreadsRef.current[threadId]) {
      notify('只有 Harness 正在运行该会话时，才能将排队消息改为插话。', 'warning')
      return
    }
    setBusy((current) => ({ ...current, [`promote:${queue.id}`]: true }))
    try {
      await trackSteer(threadId, activeTurnId, queue.clientUserMessageId,
        () => promoteQueuedSubmission(appServer, threadId, activeTurnId, queue))
      setQueues((current) => ({ ...current, [threadId]: (current[threadId] ?? []).filter((item) => item.id !== queue.id) }))
    } catch (error) {
      await loadQueue(threadId)
      notify('未能改为插话；消息已尝试恢复到队列', 'error', error, { threadId })
    } finally {
      setBusy((current) => ({ ...current, [`promote:${queue.id}`]: false }))
    }
  }, [loadQueue, notify, trackSteer])

  const startQueue = useCallback(async (targetThreadId?: string) => {
    const threadId = targetThreadId ?? selectedThreadIdRef.current
    if (!threadId || activeTurnIdsRef.current[threadId]) return
    const queue = queues[threadId] ?? []
    if (queue.length === 0) return
    locallyStartingRef.current.add(threadId)
    setThreadStarting(threadId, true)
    try {
      const response = await appServer.startQueue(threadId, queue[0].id)
      if (!completedTurnIdsRef.current.delete(response.turn.id)) setActiveTurn(threadId, response.turn.id, true)
    } catch (error) {
      notify('无法继续队列', 'error', error, { threadId })
    } finally {
      locallyStartingRef.current.delete(threadId)
      setThreadStarting(threadId, false)
    }
  }, [notify, queues, setActiveTurn, setThreadStarting])

  const renameThread = useCallback(async (threadId: string, name: string) => {
    try {
      await appServer.renameThread(threadId, name.trim())
      updateThread(threadId, (thread) => ({ ...thread, name: name.trim() || null }))
      updateDetail(threadId, (detail) => ({ ...detail, thread: { ...detail.thread, name: name.trim() || null } }))
    } catch (error) {
      notify('无法重命名会话', 'error', error, { threadId })
    }
  }, [notify, updateDetail, updateThread])

  const archiveThread = useCallback(async (threadId: string, fromAssistant = false) => {
    try {
      const archivedThread = threadsRef.current.find((thread) => thread.id === threadId)
      const emptyDraft = isUnstartedLocalThread(threadId)
      if (fromAssistant) {
        const { thread } = await appServer.readThread({ threadId, includeTurns: false })
        if (thread.status.type === 'active' || activeTurnIdsRef.current[threadId] || locallyStartingRef.current.has(threadId)) {
          throw new Error('会话正在运行，请在当前轮结束后归档。')
        }
        if (emptyDraft || draftContentThreadIdsRef.current.has(threadId)) throw new Error('会话有未发送草稿。')
      }
      if (emptyDraft && draftContentThreadIdsRef.current.has(threadId)) {
        notify('会话有未发送草稿，请先发送或清空草稿后再归档。', 'warning', undefined, { threadId })
        return
      }
      if (emptyDraft) {
        // Empty local threads have nothing to archive. Close them, accepting
        // missing rollout only for this positively identified draft case.
        await appServer.deleteThread(threadId).catch((error) => {
          if (!isMissingRollout(error)) throw error
        })
        unstartedDraftThreadIdsRef.current.delete(threadId)
        draftContentThreadIdsRef.current.delete(threadId)
        draftInitialCwdsRef.current.delete(threadId)
        unloadedDraftSettingsRef.current.delete(threadId)
        setDetails((current) => {
          const next = { ...current }
          delete next[threadId]
          return next
        })
        setThreadRoots((current) => {
          const next = { ...current }
          delete next[threadId]
          return next
        })
        setThreadGitCwds((current) => {
          const next = { ...current }
          delete next[threadId]
          return next
        })
      } else {
        await appServer.archiveThread(threadId)
      }
      ++threadListRequestRef.current
      pendingCatalogThreadIdsRef.current.delete(threadId)
      setThreads((current) => current.filter((thread) => thread.id !== threadId))
      if (selectedThreadIdRef.current === threadId) {
        if (archivedThread?.cwd) rememberNextThreadCwd(archivedThread.cwd)
        selectedThreadIdRef.current = null
        setSelectedThreadId(null)
      }
      notify(emptyDraft ? '已关闭空白会话' : '已归档会话', 'info', undefined, { threadId, silent: true })
    } catch (error) {
      if (fromAssistant) throw error
      notify('无法归档会话', 'error', error, { threadId })
    }
  }, [isUnstartedLocalThread, notify, rememberNextThreadCwd])

  const archiveOldThreads = useCallback(async () => {
    if (busy.archiveOldThreads) return

    setBusy((current) => ({ ...current, archiveOldThreads: true }))
    try {
      const cutoff = Date.now() / 1_000 - 3 * 24 * 60 * 60
      const result = await archiveThreadsBefore(appServer, cutoff, navigation.pinnedThreadIds)
      if (result.candidateCount === 0) {
        notify('没有超过 3 天的会话需要归档', 'info', undefined, { silent: true })
        return
      }

      const archivedIds = new Set(result.archivedIds)

      if (archivedIds.size > 0) {
        setThreads((current) => current.filter((thread) => !archivedIds.has(thread.id)))
        if (archivedIds.has(selectedThreadIdRef.current ?? '')) {
          selectedThreadIdRef.current = null
          setSelectedThreadId(null)
        }
      }

      if (result.failedCount > 0) {
        const message = archivedIds.size > 0
          ? `已归档 ${archivedIds.size} 个 3 天前的会话；${result.failedCount} 个未能归档`
          : `未能归档 ${result.failedCount} 个 3 天前的会话`
        notify(message, archivedIds.size > 0 ? 'warning' : 'error')
      } else {
        notify(`已归档 ${archivedIds.size} 个 3 天前的会话`, 'info', undefined, { silent: true })
      }
    } catch (error) {
      notify(`无法归档旧会话`, 'error', error)
    } finally {
      setBusy((current) => ({ ...current, archiveOldThreads: false }))
    }
  }, [busy.archiveOldThreads, navigation.pinnedThreadIds, notify])

  const unarchiveThread = useCallback(async (threadId: string) => {
    try {
      await appServer.unarchiveThread(threadId)
      notify('已恢复会话', 'info', undefined, { threadId })
    } catch (error) {
      notify('无法恢复会话', 'error', error, { threadId })
      return
    }
    // Land the user on the restored conversation: switch back to the active
    // view and open it (resume works again once unarchived).
    await openThread(threadId)
  }, [notify, openThread])

  const answerApproval = useCallback(async (request: ApprovalRequest, decision: unknown, propagateError = false) => {
    const questionKey = request.method === ASYNC_USER_INPUT_METHOD || request.method === 'item/tool/requestUserInput'
      ? JSON.stringify([request.threadId, request.params.turnId, request.method, request.id]) : null
    if (questionKey && answeringQuestions.current.has(questionKey)) throw new Error('正在提交这个回答')
    if (questionKey) answeringQuestions.current.add(questionKey)
    try {
      if (request.method === ASYNC_USER_INPUT_METHOD) {
        const input = [textInput(asyncUserInputAnswer(request, decision as UserInputResponse))]
        const activeTurnId = activeTurnIdsRef.current[request.threadId]
        if (!activeTurnId) {
          await startTurn(request.threadId, null, input)
        } else {
          if (!ownedActiveThreadsRef.current[request.threadId]) throw new Error('该会话正由其他客户端运行；请等待当前轮结束。')
          await submitTrackedActiveInput({
            threadId: request.threadId,
            activeTurnId,
            clientUserMessageId: newClientId(),
            input,
            mode: 'interject',
          })
        }
        return
      }
      await runtime.respond(request.id, serverRequestResponse(request.method, decision), {
        threadId: request.threadId,
        turnId: typeof request.params.turnId === 'string' ? request.params.turnId : undefined,
        method: request.method,
      })
      setApprovals((current) => ({
        ...current,
        [request.threadId]: (current[request.threadId] ?? []).filter((item) => item.id !== request.id),
      }))
      const remaining = (approvalsRef.current[request.threadId] ?? []).filter((item) => item.id !== request.id)
      if (remaining.length === 0 && activeTurnIdsRef.current[request.threadId]) persistBadge(request.threadId, 'working')
    } catch (error) {
      notify(request.method === 'item/tool/requestUserInput' || request.method === ASYNC_USER_INPUT_METHOD ? '无法提交回答' : '无法提交审批结果', 'error', error, { threadId: request.threadId })
      if (propagateError || request.method === ASYNC_USER_INPUT_METHOD || request.method === 'item/tool/requestUserInput') throw error
    } finally {
      if (questionKey) answeringQuestions.current.delete(questionKey)
    }
  }, [notify, persistBadge, startTurn, submitTrackedActiveInput])

  const handleTitleGeneratorEvent = useCallback((method: string, params: JsonObject): boolean => {
    const generatorThreadId = eventThreadId(params)
    if (!generatorThreadId) return false
    const generator = titleGeneratorsRef.current.get(generatorThreadId)
    if (!generator) return false

    const result = reduceTitleGeneratorEvent(generator, method, params)
    if (result.kind === 'pending') {
      titleGeneratorsRef.current.set(generatorThreadId, result.state)
    } else {
      const { generatedText, title, turn } = result
      recordTitleDiagnostic({
        level: 'info',
        event: 'generation.completed',
        method: 'turn/completed',
        threadId: generator.targetThreadId,
        generatorThreadId,
        attemptId: generator.attemptId,
        stage: 'turn/completed',
        generatedChars: generatedText.length,
        accepted: Boolean(title),
        status: turn?.status,
        durationMs: Math.round(performance.now() - generator.startedAt),
      })
      titleGeneratorsRef.current.delete(generatorThreadId)
      generatingTitlesRef.current.delete(generator.targetThreadId)
      titleGeneratorResolversRef.current.get(generatorThreadId)?.(generatedText || null)
      titleGeneratorResolversRef.current.delete(generatorThreadId)
    }
    return true
  }, [])

  const handleRecapGeneratorEvent = useCallback((method: string, params: JsonObject): boolean => {
    const generatorThreadId = eventThreadId(params)
    if (!generatorThreadId) return false
    const generator = recapGeneratorsRef.current.get(generatorThreadId)
    if (!generator) return false

    const result = reduceRecapGeneratorEvent(generator, method, params)
    if (result.kind === 'pending') {
      recapGeneratorsRef.current.set(generatorThreadId, result.state)
    } else {
      const { recap } = result
      recapGeneratorsRef.current.delete(generatorThreadId)
      recapInFlightThreadRef.current = null
      recordRecapDiagnostic({
        level: 'info',
        event: 'recap.completed',
        method: 'turn/completed',
        threadId: generator.targetThreadId,
        generatorThreadId,
        attemptId: generator.attemptId,
        stage: 'turn/completed',
        accepted: Boolean(recap),
        durationMs: Math.round(performance.now() - generator.startedAt),
      })
      if (recap) {
        recapLastRecappedCountRef.current = recapCompletedTurnsRef.current
        setRecapBanner({ threadId: generator.targetThreadId, text: recap, createdAt: Date.now() })
      }
    }
    return true
  }, [])

  const handleEvent = useCallback((event: AppServerEvent) => {
    const method = event.method
    const params = event.params ?? {}
    if (!method) return
    if (isStructuredCodexTaskThread(eventThreadId(params) ?? '')) return

    if (handleTitleGeneratorEvent(method, params)) return
    if (handleRecapGeneratorEvent(method, params)) return

    const emitQuestion = (request: ApprovalRequest) => {
      const thread = threadsRef.current.find((thread) => thread.id === request.threadId) ?? detailsRef.current[request.threadId]?.thread
      for (const listener of questionListenersRef.current) listener({ request, title: thread ? threadTitle(thread) : 'Codex 会话' })
    }

    if (event.id !== undefined && isServerRequestMethod(method)) {
      const threadId = eventThreadId(params)
      if (threadId) {
        const request: ApprovalRequest = { id: event.id, method, params, threadId }
        setApprovals((current) => ({ ...current, [threadId]: [
          ...(current[threadId] ?? []).filter((item) => item.id !== request.id && !(
            method === 'item/tool/requestUserInput' && item.method === method
            && item.params.turnId === request.params.turnId && questionRequestIdentity(item) === questionRequestIdentity(request)
          )), request,
        ] }))
        persistBadge(threadId, 'approval')
        if (method === 'item/tool/requestUserInput') emitQuestion(request)
      }
      return
    }

    if (method === 'thread/started') {
      const thread = params.thread as Thread | undefined
      if (thread && !thread.ephemeral && !thread.harnessAssistant) {
        // Started/resumed notifications do not carry archive membership.
        void refreshThreads().catch((error) => notify(`无法刷新会话`, 'error', error))
      }
      return
    }

    if (method === 'thread/settings/updated') {
      const threadId = eventThreadId(params)
      const settings = params.threadSettings as JsonObject | undefined
      const cwd = typeof settings?.cwd === 'string' ? settings.cwd : null
      const localThread = threadId ? threadsRef.current.find((candidate) => candidate.id === threadId) : undefined
      const localDetail = threadId ? detailsRef.current[threadId] : undefined
      recordWorkspaceContextDiagnostic({
        level: 'info',
        event: 'thread.settings-event.received',
        threadId: threadId ?? undefined,
        method,
        context: {
          source: 'useHarness.handleEvent',
          selectedThreadId: selectedThreadIdRef.current,
          selectedThreadMatches: Boolean(threadId && selectedThreadIdRef.current === threadId),
          currentThreadCwd: localThread?.cwd ?? null,
          currentDetailCwd: localDetail?.thread.cwd ?? null,
          eventCwd: cwd,
          hasThreadSettings: Boolean(settings),
        },
      })
      if (threadId && cwd && settings) {
        const sandbox = eventSandboxPolicy(settings.sandboxPolicy)
        const profile = eventPermissionProfile(settings.activePermissionProfile)
        const model = typeof settings?.model === 'string' ? settings.model : null
        const nextThreadSettings = eventThreadSettings(settings)
        threadMappingVersionsRef.current[threadId] = (threadMappingVersionsRef.current[threadId] ?? 0) + 1
        setThreadRoots((current) => {
          const next = { ...current }
          delete next[threadId]
          return next
        })
        setThreadGitCwds((current) => {
          const next = { ...current }
          delete next[threadId]
          return next
        })
        updateThread(threadId, (thread) => ({ ...thread, cwd, gitInfo: null }))
        updateDetail(threadId, (detail) => reduceThreadDetailEvent(detail, {
          type: 'settingsUpdated',
          cwd,
          sandbox,
          activePermissionProfile: profile,
          model,
          threadSettings: nextThreadSettings,
        }))
        const thread = threadsRef.current.find((candidate) => candidate.id === threadId)
        if (thread) void mapThreadRoots([{ ...thread, cwd }])
      }
      return
    }

    if (method === 'thread/closed') {
      const threadId = eventThreadId(params)
      if (threadId && isUnstartedLocalThread(threadId) && !unloadedDraftSettingsRef.current.has(threadId)) {
        unloadedDraftSettingsRef.current.set(threadId, {})
      }
      return
    }

    if (method === 'thread/status/changed') {
      const threadId = eventThreadId(params)
      const status = params.status as Thread['status'] | undefined
      if (threadId && status) {
        updateThread(threadId, (thread) => status.type === 'active'
          ? touchThreadActivity({ ...thread, status })
          : { ...thread, status })
        updateDetail(threadId, (detail) => reduceThreadDetailEvent(detail, { type: 'statusChanged', status }))
        if (status.type === 'systemError') persistBadge(threadId, 'error')
      }
      return
    }

    if (method === 'thread/name/updated') {
      const threadId = eventThreadId(params)
      const name = typeof params.threadName === 'string' ? params.threadName : null
      if (threadId) {
        updateThread(threadId, (thread) => ({ ...thread, name }))
        updateDetail(threadId, (detail) => reduceThreadDetailEvent(detail, { type: 'nameUpdated', name }))
      }
      return
    }

    if (method === 'thread/tokenUsage/updated') {
      const threadId = eventThreadId(params)
      const tokenUsage = parseEventTokenUsage(params.tokenUsage)
      if (threadId && tokenUsage) {
        setThreadTokenUsages((current) => ({ ...current, [threadId]: tokenUsage }))
      }
      return
    }

    if (method === 'turn/plan/updated') {
      const threadId = eventThreadId(params)
      const plan = parseEventTurnPlan(params.plan)
      if (threadId && plan) setThreadPlans((current) => ({ ...current, [threadId]: plan }))
      return
    }

    if (method === 'turn/started') {
      const threadId = eventThreadId(params)
      const turn = eventTurn(params.turn)
      if (threadId && turn) {
        if (!completedTurnIdsRef.current.has(turn.id)) {
          const owned = ownsStartedTurn({
            activeTurnIds: activeTurnIdsRef.current,
            ownedActiveThreads: ownedActiveThreadsRef.current,
          }, threadId, turn.id, locallyStartingRef.current.has(threadId))
          setActiveTurn(threadId, turn.id, owned)
        }
        updateDetail(threadId, (detail) => reduceThreadDetailEvent(detail, { type: 'turnStarted', turn }))
      }
      return
    }

    if (method === 'item/started' || method === 'item/completed') {
      const threadId = eventThreadId(params)
      const turnId = typeof params.turnId === 'string' ? params.turnId : null
      const item = eventThreadItem(params.item)
      if (threadId && turnId && item) {
        const questionRequest = asyncUserInputRequest(threadId, item, turnId)
        if (questionRequest) emitQuestion(questionRequest)
        const observedAt = Date.now()
        updateDetail(threadId, (detail) => reduceThreadDetailEvent(detail, { type: 'itemUpserted', turnId, item, observedAt, phase: method === 'item/started' ? 'started' : 'completed' }))
        acknowledgeSteer(threadId, turnId, item)
      }
      return
    }

    if (method === 'item/agentMessage/delta') {
      const threadId = eventThreadId(params)
      const itemId = typeof params.itemId === 'string' ? params.itemId : null
      const delta = typeof params.delta === 'string' ? params.delta : ''
      if (threadId && itemId) {
        queueDetailDelta(threadId, 'agentMessageDelta', itemId, delta)
      }
      return
    }

    if (method === 'item/commandExecution/outputDelta') {
      const threadId = eventThreadId(params)
      const itemId = typeof params.itemId === 'string' ? params.itemId : null
      const delta = typeof params.delta === 'string' ? params.delta : ''
      if (threadId && itemId) {
        queueDetailDelta(threadId, 'commandOutputDelta', itemId, delta)
      }
      return
    }

    if (method === 'turn/completed') {
      const threadId = eventThreadId(params)
      const turn = eventTurn(params.turn)
      if (threadId && turn) {
        const now = Date.now()
        for (const [turnId, completedAt] of completedTurnIdsRef.current) {
          if (now - completedAt > 60_000) completedTurnIdsRef.current.delete(turnId)
        }
        if (completedTurnIdsRef.current.size >= 256) {
          const oldest = completedTurnIdsRef.current.keys().next().value
          if (typeof oldest === 'string') completedTurnIdsRef.current.delete(oldest)
        }
        completedTurnIdsRef.current.set(turn.id, now)
        const completedThread = threadsRef.current.find((thread) => thread.id === threadId)
        const activeTurnIdBeforeCompletion = activeTurnIdsRef.current[threadId]
        const completionMatchesActive = !activeTurnIdBeforeCompletion || activeTurnIdBeforeCompletion === turn.id
        setApprovals((current) => ({
          ...current,
          [threadId]: (current[threadId] ?? []).filter((request) =>
            request.method !== 'item/tool/requestUserInput'
            || (request.params.turnId ? request.params.turnId !== turn.id : !completionMatchesActive)),
        }))
        updateDetail(threadId, (detail) => reduceThreadDetailEvent(detail, { type: 'turnCompleted', turn }))
        commitTurnOwnership(completeTurn({
          activeTurnIds: activeTurnIdsRef.current,
          ownedActiveThreads: ownedActiveThreadsRef.current,
        }, threadId, turn.id))
        if (completionMatchesActive) {
          setThreadStarting(threadId, false)
          updateThread(threadId, (thread) => touchThreadActivity({ ...thread, status: { type: 'idle' } }))
          const badge: Badge = turn.status === 'failed' ? 'error' : selectedThreadIdRef.current === threadId ? null : 'success'
          persistBadge(threadId, badge)
        }
        if (completedThread && !completedThread.ephemeral && !completedThread.harnessAssistant) {
          noteRecapTurnFinished(threadId)
          const completedEvent: TurnCompletedEvent = {
            threadId,
            turnId: turn.id,
            title: threadTitle(completedThread),
            status: turn.status,
            errorMessage: turn.error?.message,
            ...(completedThread.harnessRelay && turn.status === 'completed' && isPureRelayDispatch(
              turn.items.filter(item => isRelayDispatchTool(item.tool)),
              turn.items.filter(item => item.type === 'agentMessage' && item.phase !== 'commentary').map(item => item.text).join('\n'),
            ) ? { relayDispatchOnly: true } : {}),
            relayParentId: completedThread.harnessRelayParent ?? undefined,
          }
          for (const listener of turnCompletedListenersRef.current) listener(completedEvent)
        }

        for (const item of turn.items) acknowledgeSteer(threadId, turn.id, item)
        const restartClientIds = completionMatchesActive && turn.status === 'interrupted'
          ? pendingRestartRef.current.get(turn.id)
          : undefined
        pendingRestartRef.current.delete(turn.id)
        const restarts: PendingSteer[] = []
        let clearedCards = false
        for (const [id, steer] of trackedSteersRef.current) {
          if (steer.threadId !== threadId || steer.turnId !== turn.id) continue
          trackedSteersRef.current.delete(id)
          if (!steer.pending) continue
          clearedCards = true
          if (restartClientIds?.has(id)) restarts.push(steer.pending)
        }
        if (clearedCards) publishPendingSteers(threadId)
        if (restarts.length > 0) {
          void restartedMessageReferences(restarts).then((references) => startTurn(threadId, null, restartInputs(restarts), 'conversation-restart', references)).catch((error) => {
            notify('插话未能在停止后继续发送', 'error', error, { threadId })
          })
        }
      }
      return
    }

    if (method === 'thread/queue/changed') {
      const threadId = eventThreadId(params)
      if (threadId) void loadQueue(threadId)
      return
    }

    if (method === 'serverRequest/resolved') {
      const threadId = eventThreadId(params)
      const requestId = params.requestId
      if (threadId && (typeof requestId === 'string' || typeof requestId === 'number')) {
        setApprovals((current) => ({
          ...current,
          [threadId]: (current[threadId] ?? []).filter((request) => request.id !== requestId),
        }))
      }
      return
    }

    if (method === 'thread/archived' || method === 'thread/deleted' || method === 'thread/unarchived') {
      const threadId = eventThreadId(params)
      if (threadId) {
        pendingCatalogThreadIdsRef.current.delete(threadId)
        unstartedDraftThreadIdsRef.current.delete(threadId)
        draftContentThreadIdsRef.current.delete(threadId)
        draftInitialCwdsRef.current.delete(threadId)
        unloadedDraftSettingsRef.current.delete(threadId)
        // Only an event that moves the thread out of the current view may
        // invalidate in-flight lists and drop the entry. A late
        // thread/unarchived in the active view (e.g. after our own restore)
        // must not remove the just-restored conversation.
        const leavesCurrentView =
          method === 'thread/deleted'
          || (method === 'thread/archived' && viewModeRef.current === 'active')
          || (method === 'thread/unarchived' && viewModeRef.current === 'archived')
        if (leavesCurrentView) {
          ++threadListRequestRef.current
          setThreads((current) => current.filter((thread) => thread.id !== threadId))
        }
      }
    }
  }, [acknowledgeSteer, commitTurnOwnership, handleRecapGeneratorEvent, handleTitleGeneratorEvent, isUnstartedLocalThread, loadQueue, mapThreadRoots, notify, persistBadge, publishPendingSteers, queueDetailDelta, refreshThreads, setActiveTurn, setThreadStarting, startTurn, updateDetail, updateThread])

  useEffect(() => {
    let disposed = false
    const bootstrap = async () => {
      try {
        const restored = await loadHarnessBootstrap(runtime)
        if (disposed) return
        setWorkspaces(restored.workspaces)
        setThreadStates(restored.threadStates)
        navigationRef.current = restored.navigation
        setNavigation(restored.navigation)
        setAppearance(restored.appearance)
        setKeyboard(restored.keyboard)
        threadTitleGenerationRef.current = restored.threadTitleGeneration
        setThreadTitleGenerationState(restored.threadTitleGeneration)
        recapGenerationRef.current = restored.recapGeneration
        setRecapGenerationState(restored.recapGeneration)
        setConversationStatsState(restored.conversationStats)
        setSelectedWorkspaceRoot(restored.workspaces.find((workspace) => !restored.navigation.hiddenWorkspaceRoots.includes(workspace.root))?.root ?? null)
        const loadedThreads = await refreshThreads('active')
        if (disposed) return
        setPhase('ready')
        if (restored.rememberedThreadId && loadedThreads.some((thread) => thread.id === restored.rememberedThreadId)) {
          void selectThread(restored.rememberedThreadId, 'restore')
        }
      } catch (error) {
        if (!disposed) {
          setPhase('error')
          setBootError(messageOf(error))
        }
      }
    }
    void bootstrap()
    const unsubscribe = subscribeHarnessRuntime(
      runtime,
      handleEvent,
      (event) => {
        if (event.kind === 'disconnected') {
          handleTransportDisconnect()
          if (event.retryable === false) {
            if (transportRecoveryTimerRef.current !== null) {
              window.clearTimeout(transportRecoveryTimerRef.current)
              transportRecoveryTimerRef.current = null
            }
            notify('会话数据过大，已停止自动恢复。', 'error', event.message)
            return
          }
          notify('与 Codex 的连接已断开，正在尝试恢复会话。', 'warning', event.message)
          scheduleTransportRecovery()
        }
      },
      (error) => notify(`无法监听 App Server`, 'error', error),
    )
    return () => {
      disposed = true
      ++threadListRequestRef.current
      if (transportRecoveryTimerRef.current !== null) {
        window.clearTimeout(transportRecoveryTimerRef.current)
        transportRecoveryTimerRef.current = null
      }
      if (recapTimerRef.current !== null) {
        window.clearTimeout(recapTimerRef.current)
        recapTimerRef.current = null
      }
      unsubscribe()
    }
  }, [handleEvent, handleTransportDisconnect, notify, refreshThreads, scheduleTransportRecovery, selectThread])

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined
    if (!runtime.listenAsyncWaitStarted) return
    void runtime.listenAsyncWaitStarted(({ threadId }) => {
      void appServer.resumeThread(resumeThreadRequest(threadId)).then(async (response) => {
        if (disposed) return
        const thread = response.thread
        if (thread.harnessRelayParent && viewModeRef.current === 'active') {
          // A native dispatch can start before the child is indexed by thread/list.
          pendingCatalogThreadIdsRef.current.add(thread.id)
          if (!threadSearchRef.current.trim()) upsertThread(thread)
        }
        await applyResumedThread(threadId, response)
        if (!disposed) await refreshThreads('active')
      }).catch((error) => notify('异步任务已续跑，会话状态暂未刷新', 'warning', error, { threadId }))
    }).then((stop) => { if (disposed) stop(); else unlisten = stop })
    return () => { disposed = true; unlisten?.() }
  }, [applyResumedThread, notify, refreshThreads, upsertThread])

  // Switching threads cancels any pending recap so the banner always matches
  // the thread the user is viewing.
  useEffect(() => {
    cancelRecapTimer()
  }, [cancelRecapTimer, selectedThreadId])

  const currentThread = useMemo(
    () => threads.find((thread) => thread.id === selectedThreadId) ?? null,
    [selectedThreadId, threads],
  )
  const currentDetail = selectedThreadId ? details[selectedThreadId] ?? null : null
  const currentTokenUsage = selectedThreadId ? threadTokenUsages[selectedThreadId] ?? null : null
  const currentTaskPlan = selectedThreadId ? threadPlans[selectedThreadId] ?? null : null
  const activeTurnId = selectedThreadId ? activeTurnIds[selectedThreadId] ?? currentDetail?.activeTurnId ?? null : null
  const isCurrentNewDraft = Boolean(selectedThreadId && unstartedDraftThreadIdsRef.current.has(selectedThreadId) && !draftOrigins[selectedThreadId]
    && currentDetail && currentDetail.turns.length === 0 && currentDetail.items.length === 0
    && !activeTurnId)
  const currentForeignActive = deriveForeignActive(
    activeTurnId,
    ownedActiveThreads[selectedThreadId ?? ''] === true,
  )
  const currentRecap = recapBanner && recapBanner.threadId === selectedThreadId ? recapBanner : null

  return {
    phase,
    bootError,
    threads,
    workspaces,
    allWorkspaces: workspaceCatalog,
    threadRoots,
    threadGitCwds,
    threadStates,
    details,
    threadTokenUsages,
    threadPlans,
    navigation,
    appearance,
    keyboard,
    conversationStats,
    threadTitleGeneration,
    recapGeneration,
    queues,
    approvals,
    pendingSteers,
    startingThreadIds,
    selectedThreadId,
    selectedWorkspaceRoot,
    nextThreadCwd,
    viewMode,
    busy: {
      ...busy,
      composer: Boolean(submissionPhases[selectedThreadId ?? '']),
      workspaceRouter: submissionPhases[selectedThreadId ?? ''] === 'routing',
    },
    forkingTurnId,
    currentThread,
    currentDetail,
    isCurrentNewDraft,
    currentTokenUsage,
    currentTaskPlan,
    currentRecap,
    automaticWorkspace: Boolean(automaticWorkspaces[selectedThreadId ?? '']),
    currentRoute: routeRecords[selectedThreadId ?? ''] ?? null,
    giveRouteFeedback,
    correctRouteWorkspace,
    draftOrigins,
    onDraftThreadReplaced,
    activeTurnId,
    activeTurnIds,
    currentForeignActive,
    canTakeOverCurrentThread: currentForeignActive && takeoverTurnIds[selectedThreadId ?? ''] === activeTurnId,
    takeOverThread,
    isCurrentWorking: Boolean(activeTurnId),
    selectThread,
    openThread,
    forkThreadAtTurn,
    onTurnCompleted,
    onMessageAccepted,
    onUserInputRequested,
    notify,
    loadOlderTurns,
    chooseWorkspace,
    removeWorkspace,
    createThread,
    createRelayThread,
    resetThread,
    setThreadDraftContent,
    generateConversationTitle,
    assistantThreadId: assistantThreadRef.current,
    assistantThread: {
      submitting: Boolean(submissionPhases[assistantThreadRef.current ?? '']),
      create: createAssistantThread,
      send: (threadId: string, input: UserInput[], mode: 'interject' | 'queue', references?: MessageReference[]) =>
        sendMessage(input, mode, references, undefined, threadId),
      stop: stopTurn,
      removeQueue,
      promoteQueue,
      startQueue,
    },
    startTurnInThread: (threadId: string, prompt: string, trigger?: CodexTurnTrigger) => startTurn(threadId, prompt, undefined, trigger),
    sendMessage,
    prepareRemoteThread,
    sendRemoteMessage,
    stopRemoteTurn,
    continueAfterFailure,
    stopTurn,
    interruptAgentThread,
    editQueue,
    removeQueue,
    promoteQueue,
    startQueue,
    renameThread,
    archiveThread,
    archiveOldThreads,
    unarchiveThread,
    answerApproval,
    setNavigationLayout,
    setThreadSort,
    setWorkspaceSort,
    setManualThreadOrder,
    toggleThreadPinned,
    setThreadPinned,
    toggleWorkspacePinned,
    setSidebarWidth,
    setSidebarUnpinnedCount,
    setSidebarListSplitRatio,
    setSidebarCollapsed,
    setFontSize,
    resetFontSizes,
    setTheme,
    setSendShortcut,
    setFollowUpMode,
    setActionShortcut,
    resetActionShortcuts,
    setThreadTitleGeneration,
    setRecapGeneration,
    setConversationStats,
    setSelectedWorkspaceRoot: selectWorkspaceRoot,
    changeThreadWorkspace,
    updateConversationSettings,
    setViewMode: async (mode: ViewMode) => {
      setViewMode(mode)
      try {
        await refreshThreads(mode)
      } catch (error) {
        notify(`无法读取会话`, 'error', error)
      }
    },
    searchThreads: async (term: string) => {
      threadSearchRef.current = term
      try {
        await refreshThreads(viewModeRef.current, term)
      } catch (error) {
        notify(`无法搜索会话`, 'error', error)
      }
    },
    refresh: async () => {
      try {
        await refreshThreads()
      } catch (error) {
        notify(`无法刷新会话`, 'error', error)
      }
    },
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
