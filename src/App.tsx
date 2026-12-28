import { useConversationNavigation, useRevealConversation } from './features/interface/useConversationNavigation'
import { useWorkbench } from './features/workbench/useWorkbench'
import { useNativeAgents } from './features/claude/useNativeAgents'
import { NativeAgentContext } from './features/claude/nativeAgentContext'
import { NativeAgentView } from './features/claude/NativeAgentView'
import { useDesktopAssistantHost } from './features/desktop-pet/desktopAssistantHost'
import type { AssistantSession } from './features/assistant/sessionAssistant'
import type { AssistantMutation } from './core/desktop-pet/assistantTypes'
import { HarnessNotificationSources, useDesktopPet } from './features/desktop-pet/useDesktopPet'
import { HarnessAssistant } from './features/assistant/HarnessAssistant'
import { RelayWorkerCards } from './features/superbot/SuperbotRelayCard'
import { SuperbotView } from './features/superbot/SuperbotView'
import { useAsyncWaitPrefill } from './core/async-waits/useAsyncWaitPrefill'
import { RouterSettings } from './features/settings/RouterSettings'
import { useRouterSummaries } from './core/workspace-router/react'
import { useSeaTalkSync } from './core/seatalk/react'
import { RouterFeedbackCard } from './features/conversation/RouterFeedbackCard'
import { AsyncWaitApprovals } from './core/async-waits/AsyncWaitApprovals'
import { AsyncWaitPanel } from './core/async-waits/AsyncWaitPanel'
import { useQuestionLinks } from './features/conversation/useQuestionLinks'
import type { QuestionNotificationService } from './core/questions/types'
import { useInterfaceMode } from './features/interface/useInterfaceMode'
import { useViewHistory, viewConversation } from './features/interface/useViewHistory'
import { useManagement } from './core/management/react'
import type { TeamsService } from './core/teams/types'
import { useTeamsService } from './core/teams/react'
import { MemoryButton } from './features/memory/MemoryButton'
import { createMemoryService } from './core/memory/service'
import { createProjectOnboarding } from './core/project-onboarding/service'
import { onboardingHistory } from './core/project-onboarding/history'
import { prepareProjectInput, projectBindingNotice } from './core/project-onboarding/context'
import { appServer } from './core/runtime/appServerClient'
import { ONBOARDING_REQUEST_STATE_PREFIX, type ProjectOnboardingService } from './core/project-onboarding/types'
import { notifications } from './core/notifications/service'
import type { NotificationAction } from './core/notifications/store'
import { ConversationReminders, NotificationCenter, OperationFeedback } from './features/notifications/Notifications'
import { useReleaseNotifications } from './features/notifications/useReleaseNotifications'
import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { Bell, Bot, ChevronLeft, ChevronRight, ChevronUp, Clock3, GitBranch, MessageSquareText, PanelLeftClose, RotateCw, Workflow } from 'lucide-react'
import { useAgentRunService } from './core/agent-runs/react'
import type { AgentRunService } from './core/agent-runs/types'
import { DEFAULT_FONT_SIZES, threadTitle, type CodexConfig, type HarnessActionId, type MessageReference, type UserInput } from './core/domain/codex'
import type { LocalConnectorService } from './core/local-connectors/types'
import type { CodexRadarService } from './core/codex-radar/types'
import type { ConversationService } from './core/conversations/types'
import type { SystemNotificationService } from './core/notifications/types'
import type { QuickCommandService } from './core/quick-commands/types'
import type { HarnessFilesService, HarnessInstructionConfig } from './core/harness-files/types'
import { PluginConversationBanner, PluginComposerAction, PluginHostProvider, PluginNewThreadPanel, PluginTabBoundary, PluginThreadHeaderAction, PluginTurnAction, usePluginHost } from './core/plugins/react'
import { QuickActionPanel } from './core/plugins/QuickActionPanel'
import { QuickCommandPanel } from './core/plugins/QuickCommandPanel'
import { useWorkspaceRelease } from './core/release-command/useWorkspaceRelease'
import { resolveQuickPanelAnchor, shouldShowQuickPanels } from './core/plugins/quickPanelLayout'
import { runtime } from './core/runtime/bridge'
import { Sidebar } from './features/navigation/Sidebar'
import { useDelayedSend } from './features/conversation/useDelayedSend'
import { Composer, type ComposerDraft } from './features/conversation/Composer'
import { DelegationReturnCard } from './features/conversation/DelegationReturnCard'
import { insertComposerPrompt } from './features/conversation/composerInput'
import { composerDraftHasContent, ComposerDraftWriter, restoreComposerDrafts, sameComposerDraft } from './features/conversation/composerDraftStorage'
import { useHandover } from './features/handover/useHandover'
import { ConversationStats, turnStartedAtMilliseconds } from './features/conversation/ConversationStats'
import { useThreadCreditUsage } from './features/conversation/useThreadCreditUsage'
import { useRelayChildCost } from './features/conversation/useRelayChildCost'
import { RetainedTab } from './features/conversation/RetainedTab'
import { ConversationHeader, ConversationView } from './features/conversation/ConversationView'
import { QueueDock } from './features/conversation/QueueDock'
import { useUnifiedHarness } from './features/conversation/useUnifiedHarness'
import { RelayChildQuestions } from './features/conversation/RelayChildQuestions'
import { RelayDock } from './features/navigation/RelayDock'
import { collectNativeAgentActivities, subAgentParentId } from './features/conversation/agentActivity'
import { useCodexCore } from './features/codex/useCodexCore'
import { useCodexProviderRecovery } from './features/codex/useCodexProviderRecovery'
import { useCodexUpdate } from './features/codex/useCodexUpdate'
import { CodexUpdatePanel } from './features/codex/CodexUpdatePanel'
import { orderConversationTabs, parseConversationTabOrder, reorderConversationTabs } from './features/conversation/tabOrder'
import { conversationComposerState, conversationTabSupportsFocus } from './features/conversation/tabFocus'
import { actionForShortcut, tabIndexForAction, threadIndexForAction } from './features/actions/harnessActions'
import { NumberBadge } from './components/NumberBadge'
import { useModifierKey } from './hooks/useModifierKey'
import { builtInPlugins, defaultPluginInstances } from './plugins'
import type { UsageService } from './core/usage/types'
import type { CodexAnalyticsService } from './core/codex-analytics/types'
import type { ApiWorkbenchService } from './core/api-workbench/types'
import type { TerminalService } from './core/terminal/types'
import type { AppLauncherService } from './core/app-launcher/types'
import { createProjectDocService } from './core/project-docs/service'
import { ProjectDocApprovalCards } from './features/conversation/ProjectDocApprovalCards'
import { useProjectBinding } from './features/project-doc/useProjectBinding'
import { PROJECT_DOC_TAB_KEY } from './plugins/project-doc'
import { archiveStore } from './plugins/project-doc/archiveStore'

const Workbench = lazy(() => import('./features/workbench/Workbench').then((module) => ({ default: module.Workbench })))

const ASYNC_WAIT_TAB_KEY = 'async-waits'
const ROUTER_TAB_KEY = 'router'
const RELAY_TAB_KEY = 'relay-workflow'
const CORE_TABS = new Map([
  ['chat', { label: '对话', icon: MessageSquareText }],
  [ASYNC_WAIT_TAB_KEY, { label: '异步任务', icon: Clock3 }],
  [ROUTER_TAB_KEY, { label: 'Router', icon: GitBranch }],
  [RELAY_TAB_KEY, { label: '路由会话', icon: Workflow }],
])
const CONVERSATION_TAB_ORDER_KEY = 'conversationTabOrder'
// 项目文档服务是无状态桥接封装，模块级单例即可（绑定走 appState，读写直连 Rust store）。
const projectDocs = createProjectDocService()
const memory = createMemoryService(notifications)
const RelayWorkflow = lazy(() => import('./features/relay/RelayWorkflow').then((module) => ({ default: module.RelayWorkflow })))
const SettingsDialog = lazy(() => import('./features/settings/SettingsDialog').then((module) => ({ default: module.SettingsDialog })))
const PluginSettingsDialog = lazy(() => import('./features/settings/SettingsDialog').then((module) => ({ default: module.PluginSettingsDialog })))

export default function App() {
  useEffect(() => { void notifications.initialize() }, [])
  const harness = useUnifiedHarness()
  useRouterSummaries(harness.workspaces, harness.phase === 'ready')
  useSeaTalkSync(harness)
  const codex = useCodexCore(harness.updateConversationSettings)
  const selectAgentRunThread = useCallback(
    (threadId: string) => harness.selectThread(threadId, 'agent-run'),
    [harness.selectThread],
  )
  const agentRuns = useAgentRunService(selectAgentRunThread, harness.startTurnInThread)
  const onboardingHarness = useRef(harness)
  onboardingHarness.current = harness
  const onboarding = useMemo(() => createProjectOnboarding({
    requests: runtime.projectOnboardingRequests,
    saveRequest: request => runtime.setAppState(`${ONBOARDING_REQUEST_STATE_PREFIX}${request.id}`, JSON.stringify(request)),
    removeRequest: id => runtime.setAppState(`${ONBOARDING_REQUEST_STATE_PREFIX}${id}`, ''),
    saved: runtime.projectDocPendingOnboardings,
    source: async threadId => {
      let thread = onboardingHarness.current.threads.find(t => t.id === threadId)
      if (!thread && threadId.startsWith('claude:')) {
        const session = (await runtime.listClaudeSessions()).find(s => s.id === threadId)
        if (session) return { threadId, title: session.title, cwd: session.cwd }
      }
      if (!thread && !threadId.startsWith('claude:')) thread = (await appServer.readThread({ threadId, includeTurns: false })).thread
      if (!thread?.cwd) throw new Error('来源会话不存在或缺少工作目录')
      return { threadId, title: threadTitle(thread), cwd: thread.cwd }
    },
    busy: threadId => Boolean(onboardingHarness.current.workingThreadIds[threadId]),
    history: onboardingHistory,
    project: projectDocs.read,
    binding: projectDocs.threadBinding,
    commit: projectDocs.commitOnboarding,
    finish: projectDocs.finishOnboarding,
  }, projectDocs), [])
  useEffect(() => harness.onMessageAccepted(onboarding.messageAccepted), [harness.onMessageAccepted, onboarding])
  useEffect(() => { void onboarding.resumeBindings() }, [onboarding, harness.workingThreadIds])
  useEffect(() => { if (harness.phase === 'ready') void onboarding.restoreSaved().catch(() => {}) }, [onboarding, harness.phase])
  const teams = useTeamsService(agentRuns)
  const navigation = useConversationNavigation(harness.openThread)
  const harnessInstructionConfig = useRef(resolveHarnessInstructionConfig(codex.config))
  harnessInstructionConfig.current = resolveHarnessInstructionConfig(codex.config)
  const services = useMemo(() => ({
    'harness.agentRuns': agentRuns,
    'harness.teams': teams,
    'harness.notifications': notifications,
    'harness.projectDocs': projectDocs,
    'harness.projectOnboarding': onboarding,
    'harness.localConnectors': {
      health: runtime.localConnectorHealth,
      listMessages: runtime.localConnectorListMessages,
      sendMessage: runtime.localConnectorSendMessage,
    } satisfies LocalConnectorService,
    'harness.codexRadar': {
      modelTable: runtime.codexRadarModelTable,
    } satisfies CodexRadarService,
    'harness.usage': {
      cachedSnapshot: runtime.usageCachedSnapshot,
      refreshSnapshot: runtime.usageRefreshSnapshot,
    } satisfies UsageService,
    'harness.codexAnalytics': {
      configure: runtime.codexAnalyticsConfigure,
      snapshot: runtime.codexAnalyticsSnapshot,
      costs: runtime.codexAnalyticsCosts,
      refreshMetadata: runtime.codexAnalyticsRefreshMetadata,
      threadUsage: runtime.codexAnalyticsThreadUsage,
    } satisfies CodexAnalyticsService,
    'harness.quickCommands': {
      run: runtime.runQuickCommand,
    } satisfies QuickCommandService,
    'harness.questionNotifications': {
      send: async (...args) => {
        // Session branches carry actionable questions. Retain the older cards
        // as a fallback when the remote session channel is offline.
        try {
          const status = await runtime.seatalkRemoteCall<{ reachable: boolean; connected: boolean }>('status')
          if (status.reachable && status.connected) return
        } catch { /* Older Bridge versions still support question cards. */ }
        await runtime.sendQuestionNotification(...args)
      },
    } satisfies QuestionNotificationService,
    'harness.conversations': {
      onUserInputRequested: harness.onUserInputRequested,
      onTurnCompleted: harness.onTurnCompleted,
      onMessageSubmitted: harness.onMessageSubmitted,
      openThread: navigation.openThread,
    } satisfies ConversationService,
    'harness.systemNotifications': {
      requestPermission: runtime.requestSystemNotificationPermission,
      send: runtime.sendSystemNotification,
      dismissThread: runtime.dismissThreadSystemNotifications,
      onClick: runtime.listenSystemNotificationClicks,
    } satisfies SystemNotificationService,
    'harness.files': {
      configurationKey: (provider = 'codex') => JSON.stringify(harnessInstructionConfigFor(harnessInstructionConfig.current, provider)),
      list: (cwd, provider = 'codex') => {
        const config = harnessInstructionConfigFor(harnessInstructionConfig.current, provider)
        return runtime.listHarnessFiles(cwd, config.fallbackFilenames, config.maxBytes, provider)
      },
      read: (cwd, path, provider = 'codex') => {
        const config = harnessInstructionConfigFor(harnessInstructionConfig.current, provider)
        return runtime.readHarnessFile(cwd, path, config.fallbackFilenames, provider)
      },
      write: (cwd, path, content, provider = 'codex', expectedContent) => {
        const config = harnessInstructionConfigFor(harnessInstructionConfig.current, provider)
        return runtime.writeHarnessFile(cwd, path, content, config.fallbackFilenames, provider, expectedContent)
      },
      createDirectory: (cwd, path, provider = 'codex') => {
        const config = harnessInstructionConfigFor(harnessInstructionConfig.current, provider)
        return runtime.createHarnessDirectory(cwd, path, config.fallbackFilenames, provider)
      },
      rename: (cwd, path, nextPath, provider = 'codex') => {
        const config = harnessInstructionConfigFor(harnessInstructionConfig.current, provider)
        return runtime.renameHarnessPath(cwd, path, nextPath, config.fallbackFilenames, provider)
      },
      remove: (cwd, path, provider = 'codex') => {
        const config = harnessInstructionConfigFor(harnessInstructionConfig.current, provider)
        return runtime.removeHarnessPath(cwd, path, config.fallbackFilenames, provider)
      },
    } satisfies HarnessFilesService,
    'harness.apiWorkbench': {
      load: runtime.apiWorkbenchLoad,
      save: runtime.apiWorkbenchSave,
      send: runtime.apiWorkbenchSend,
      chooseImportFiles: runtime.chooseApiWorkbenchImportFiles,
      readImportFile: runtime.apiWorkbenchReadImportFile,
    } satisfies ApiWorkbenchService,
    'harness.terminal': {
      create: runtime.terminalCreate,
      write: runtime.terminalWrite,
      resize: runtime.terminalResize,
      close: runtime.terminalClose,
      openIterm: runtime.terminalOpenIterm,
      onEvent: runtime.listenTerminalEvents,
      recordDiagnostic: (diagnostic) => runtime.recordClientDiagnostic({ area: 'terminal', ...diagnostic }),
    } satisfies TerminalService,
    'harness.appLauncher': {
      open: runtime.openWorkspaceApp,
      deliveryContext: runtime.workspaceDeliveryContext,
      openUrl: runtime.openExternalUrl,
    } satisfies AppLauncherService,
  }), [teams, agentRuns, onboarding, harness.onTurnCompleted, harness.onMessageSubmitted, harness.onUserInputRequested, navigation.openThread])

  useEffect(() => {
    const recordUnhandledError = () => {
      void runtime.recordClientDiagnostic({
        level: 'error',
        area: 'frontend',
        event: 'unhandled.error',
        errorCode: 'unhandled_error',
      }).catch(() => undefined)
    }
    window.addEventListener('error', recordUnhandledError)
    window.addEventListener('unhandledrejection', recordUnhandledError)
    return () => {
      window.removeEventListener('error', recordUnhandledError)
      window.removeEventListener('unhandledrejection', recordUnhandledError)
    }
  }, [])

  return (
    <PluginHostProvider definitions={builtInPlugins} defaultInstances={defaultPluginInstances} services={services}>
      <HarnessShell navigation={navigation} harness={harness} agentRuns={agentRuns} teams={teams} codex={codex} onboarding={onboarding} />
    </PluginHostProvider>
  )
}

function HarnessShell({ navigation, harness, agentRuns, teams, codex, onboarding }: {
  navigation: ReturnType<typeof useConversationNavigation>
  onboarding: ProjectOnboardingService
  harness: ReturnType<typeof useUnifiedHarness>
  agentRuns: AgentRunService
  teams: TeamsService
  codex: ReturnType<typeof useCodexCore>
}) {
  const nativeAgents = useNativeAgents(harness.currentThread, harness.isCurrentWorking, harness.currentDetail?.items)
  const codexAgents = useMemo(() => {
    if (harness.selectedProvider !== 'codex') return []
    const children = collectNativeAgentActivities(harness.currentDetail?.items ?? [], {})
    return children.filter((agent) => agent.threadId !== harness.selectedThreadId).map((agent) => ({
      id: agent.threadId,
      title: agent.agentPath || agent.task || agent.threadId.slice(0, 12),
      status: harness.activeTurnIds[agent.threadId] ? 'running' : agent.status,
      model: agent.model,
      effort: agent.effort,
      tokens: harness.threadTokenUsages[agent.threadId]?.total.totalTokens,
    }))
  }, [harness.activeTurnIds, harness.currentDetail?.items, harness.selectedProvider, harness.selectedThreadId, harness.threadTokenUsages])
  const codexAgentParentId = harness.selectedProvider === 'codex' ? subAgentParentId(harness.currentThread) : undefined
  const superbotConversation = harness.selectedProvider === 'superbot'
  const localProvider = harness.selectedProvider === 'claude' ? 'claude' : 'codex'
  const restoreCodexProvider = useCodexProviderRecovery(harness.phase === 'ready')
  const selectedThreadRef = useRef(harness.selectedThreadId)
  selectedThreadRef.current = harness.selectedThreadId
  const { mode, selectMode, teamVisited } = useInterfaceMode(runtime, (error) => harness.notify('无法保存工作模式', 'error', error))
  const plugins = usePluginHost()
  const codexUpdate = useCodexUpdate(harness.selectedProvider === 'codex' ? harness.selectedThreadId : null, codex.reload)
  const flavor = import.meta.env.MODE === 'dev' ? 'dev' : 'stable'
  useManagement({ harness, codex, plugins, flavor, onboarding })
  const [selectedTab, setTab] = useState('chat')
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [selectedNotificationId, setSelectedNotificationId] = useState<string | undefined>()
  const openNotifications = (id?: string) => { selectMode('conversation'); setSelectedNotificationId(id); setFocusedTab(null); setNotificationsOpen(true) }
  const [focusedTab, setFocusedTab] = useState<string | null>(null)
  const [tabOrder, setTabOrder] = useState<string[]>([])
  const tabOrderRef = useRef<string[]>([])
  const [draggedTab, setDraggedTab] = useState<string | null>(null)
  const [tabDrop, setTabDrop] = useState<{ id: string; edge: 'before' | 'after' } | null>(null)
  const tabDragRef = useRef<{ id: string; pointerId: number; startX: number; startY: number; moved: boolean; preview: string[] | null } | null>(null)
  const suppressTabClickRef = useRef(false)
  const [settingsOpen, setSettingsOpen] = useState<false | 'appearance' | 'models'>(false)
  const [pluginsOpen, setPluginsOpen] = useState(false)
  const petVisible = useDesktopPet(target => {
    if (!target.threadId) {
      const notice = notifications.snapshot().records.find(record => record.id === target.notificationId)
      if (notice?.source === 'Codex 配置') {
        setPluginsOpen(false)
        setSettingsOpen('models')
        return
      }
      openNotifications(target.notificationId ?? undefined)
      return
    }
    void navigation.openThread(target.threadId).then(() => {
      if (target.notificationId) notifications.markRead(target.notificationId)
    }).catch(error => harness.notify('无法打开宠物提醒关联的会话', 'error', error))
  }, error => harness.notify('无法恢复桌面宠物', 'error', error))
  const questionNavigation = useQuestionLinks(harness.phase === 'ready', navigation.openThread)
  const [rawMode, setRawMode] = useState(false)
  const [rawOverrides, setRawOverrides] = useState<ReadonlySet<string>>(new Set())
  const toggleRawOverride = (messageKey: string) => setRawOverrides((current) => {
    const next = new Set(current)
    if (next.has(messageKey)) next.delete(messageKey)
    else next.add(messageKey)
    return next
  })
  const [composerDrafts, setComposerDrafts] = useState<Record<string, ComposerDraft>>({})
  const [consumedComposerDrafts, setConsumedComposerDrafts] = useState<Record<string, ComposerDraft>>({})
  const [composerDraftsLoaded, setComposerDraftsLoaded] = useState(false)
  const [composerDraftsRestored, setComposerDraftsRestored] = useState(false)
  const composerDraftWriterRef = useRef<ComposerDraftWriter | null>(null)
  const queuedComposerDraftsRef = useRef<Record<string, ComposerDraft>>({})
  const draftReplacementIdsRef = useRef<Record<string, string>>({})
  if (!composerDraftWriterRef.current) {
    composerDraftWriterRef.current = new ComposerDraftWriter(runtime, (error) => {
      harness.notify(`无法保存输入草稿`, 'error', error)
    })
  }
  useEffect(() => {
    let disposed = false
    void runtime.listComposerDrafts().then((records) => {
      if (!disposed) {
        const restored = restoreComposerDrafts(records)
        queuedComposerDraftsRef.current = restored
        setComposerDrafts(restored)
        setComposerDraftsRestored(true)
      }
    }).catch((error) => {
      if (!disposed) harness.notify(`无法恢复输入草稿`, 'error', error)
    }).finally(() => {
      if (!disposed) setComposerDraftsLoaded(true)
    })
    return () => { disposed = true }
  }, [harness.notify])
  useEffect(() => {
    if (!composerDraftsLoaded) return
    for (const [conversationId, draft] of Object.entries(composerDrafts)) {
      if (queuedComposerDraftsRef.current[conversationId] !== draft) {
        composerDraftWriterRef.current?.update(conversationId, draft)
      }
    }
    queuedComposerDraftsRef.current = composerDrafts
  }, [composerDrafts, composerDraftsLoaded])
  const previousDraftSelection = useRef<string | null>(null)
  const { isEmptyClaudeDraft, discardEmptyClaudeDraft } = harness
  useEffect(() => {
    const previous = previousDraftSelection.current
    previousDraftSelection.current = harness.selectedThreadId
    if (!previous || previous === harness.selectedThreadId || !composerDraftsRestored
      || !isEmptyClaudeDraft(previous) || harness.navigation.pinnedThreadIds.includes(previous)) return
    const canDiscard = () => {
      const draft = queuedComposerDraftsRef.current[previous]
      return selectedThreadRef.current !== previous && (!draft || !composerDraftHasContent(draft))
    }
    if (!canDiscard()) return
    void (async () => {
      await composerDraftWriterRef.current?.flush()
      if (canDiscard()) await discardEmptyClaudeDraft(previous)
    })()
  }, [composerDraftsRestored, discardEmptyClaudeDraft, harness.navigation.pinnedThreadIds, harness.selectedThreadId, isEmptyClaudeDraft])
  useEffect(() => harness.onDraftThreadReplaced?.((from, to) => {
    draftReplacementIdsRef.current[from] = to
    const draft = queuedComposerDraftsRef.current[from]
    if (!draft) return
    const empty: ComposerDraft = { text: '', collapsedPastes: [], attachments: [] }
    queuedComposerDraftsRef.current = { ...queuedComposerDraftsRef.current, [from]: empty, [to]: draft }
    composerDraftWriterRef.current?.update(to, draft)
    composerDraftWriterRef.current?.update(from, empty)
    setComposerDrafts((current) => ({ ...current, [from]: empty, [to]: draft }))
  }), [harness.onDraftThreadReplaced])
  const handover = useHandover({
    startTurnInThread: harness.startTurnInThread,
    onTurnCompleted: harness.onTurnCompleted,
    readLastAgentMessage: (threadId) => runtime.readLastAgentMessage(threadId),
    createThread: () => harness.createThread('codex'),
    setComposerDrafts,
    notify: harness.notify,
    currentThread: harness.currentThread,
    currentThreadTitle: harness.currentThread ? threadTitle(harness.currentThread) : '新会话',
  })
  // 把子 Agent 结果前插进指定会话的输入草稿（不自动发送，经人审批）。
  const injectDraft = useCallback((threadId: string, text: string) => {
    setComposerDrafts((current) => {
      const existing = current[threadId]
      const merged = insertComposerPrompt(existing?.text ?? '', text)
      const draft = { text: merged, collapsedPastes: existing?.collapsedPastes ?? [], attachments: existing?.attachments ?? [] }
      queuedComposerDraftsRef.current = { ...queuedComposerDraftsRef.current, [threadId]: draft }
      composerDraftWriterRef.current?.update(threadId, draft)
      return { ...current, [threadId]: draft }
    })
  }, [])
  const stageAsyncDraft = useCallback((threadId: string, draft: ComposerDraft) => {
    queuedComposerDraftsRef.current = { ...queuedComposerDraftsRef.current, [threadId]: draft }
    composerDraftWriterRef.current?.update(threadId, draft)
    setComposerDrafts(current => ({ ...current, [threadId]: draft }))
  }, [])
  const asyncPrefill = useAsyncWaitPrefill(composerDrafts, stageAsyncDraft, composerDraftsRestored)
  const agentRunList = useSyncExternalStore(agentRuns.subscribe, agentRuns.snapshot)
  const pendingReturnRuns = useMemo(
    () => agentRunList.filter((run) => run.parentThreadId === harness.selectedThreadId),
    [agentRunList, harness.selectedThreadId],
  )
  // 项目文档：绑定意图（方案乙，pending→locked）由 useProjectBinding 管理；
  // boundProjectId 供审批卡/自动追加用（派生自绑定），pendingProjectConflict 是跳项目 tab 时挂起的冲突 diff 请求。
  const projectBinding = useProjectBinding(projectDocs, superbotConversation ? null : harness.selectedThreadId, harness.currentThread?.cwd ?? null)
  const boundProjectId = projectBinding.binding?.projectId ?? null
  const [pendingProjectConflict, setPendingProjectConflict] = useState<{ proposalContent: string; section: string } | null>(null)
  // pending 绑定只显示读取提示；发送成功锁定后消耗。
  const [collapsedComposerKeys, setCollapsedComposerKeys] = useState<Record<string, boolean>>({})
  const [visibleThreadIds, setVisibleThreadIds] = useState<string[]>([])
  const [composerFocusRequest, setComposerFocusRequest] = useState(0)
  const [conversationFocusRequest, setConversationFocusRequest] = useState(0)
  const [focusTarget, setFocusTarget] = useState<'composer' | 'conversation'>('composer')
  const [quickActionBottom, setQuickActionBottom] = useState<number | undefined>(undefined)
  const [scrollToLatestRequest, setScrollToLatestRequest] = useState<{ threadId: string; sequence: number } | null>(null)
  const scrollRequestSequence = useRef(0)
  const conversationScrollPositions = useRef<Record<string, number>>({})
  const inputColumnRef = useRef<HTMLDivElement>(null)
  const workspace = useMemo(
    () => harness.workspaces.find((item) => item.root === harness.threadRoots[harness.selectedThreadId ?? '']) ?? null,
    [harness.selectedThreadId, harness.threadRoots, harness.workspaces],
  )
  const bench = useWorkbench(harness, teams, () => {
    nativeAgents.close()
    setTab('chat')
    setFocusedTab(null)
    setNotificationsOpen(false)
    selectMode('team')
  })
  useRevealConversation(navigation.target, harness.selectedThreadId, bench.indexLoaded ? bench.owned : undefined, (nextMode, chatId) => {
    nativeAgents.close()
    setTab('chat')
    setFocusedTab(null)
    setNotificationsOpen(false)
    setSettingsOpen(false)
    setPluginsOpen(false)
    bench.setChat(chatId)
    selectMode(nextMode)
  })
  const viewHistory = useViewHistory(runtime, (error) => harness.notify('无法保存视图会话', 'error', error))
  const personal = bench.owned.has(harness.selectedThreadId ?? '')
  useEffect(() => {
    if (bench.indexLoaded && harness.selectedThreadId && mode === (personal ? 'team' : 'conversation')) {
      viewHistory.remember(mode, harness.selectedThreadId)
    }
  }, [mode, bench.indexLoaded, personal, harness.selectedThreadId, viewHistory.remember])
  const ordinaryThreads = useMemo(() => harness.threads.filter(t => !bench.owned.has(t.id)), [harness.threads, bench.owned])
  const workChat = mode === 'team' && !!bench.chat && bench.chat === harness.selectedThreadId
  const tab = workChat ? 'chat' : selectedTab
  const studyEntry = workChat ? bench.library.entries.find(e => e.id === bench.chat) : undefined
  const studyLabel = !workChat ? undefined
    : studyEntry?.routine === 'study.learn' ? '学习导师'
    : studyEntry?.routine === 'study.review' ? '复习教练'
    : teams.snapshot().state.members.find(m => m.id === studyEntry?.member)?.name ?? '学习助手'
  function leaveWorkbench() {
    if (bench.busy && !bench.error) return
    const target = viewConversation(ordinaryThreads, viewHistory.history.conversation)
    nativeAgents.close()
    setTab('chat')
    setFocusedTab(null)
    setNotificationsOpen(false)
    if (target && target.id !== harness.selectedThreadId) {
      void harness.selectThread(target.id, 'sidebar').catch(error => harness.notify('无法恢复工作会话', 'error', error))
    }
    selectMode('conversation')
  }
  function enterWorkbench() {
    if (bench.busy && !bench.error) return
    const available = harness.workspaces.some(w => w.root === bench.studyRoot)
    const candidates = bench.library.entries.filter(e => available && e.root === bench.studyRoot && !e.failed).map(e => ({
      id: e.id,
      updatedAt: bench.sessions.get(e.id)?.recencyAt ?? bench.sessions.get(e.id)?.updatedAt ?? Date.parse(e.day) / 1000,
    }))
    const target = viewConversation(candidates, viewHistory.history.team)
    nativeAgents.close()
    setTab('chat')
    setFocusedTab(null)
    setNotificationsOpen(false)
    selectMode('team')
    if (target) void bench.open(target.id)
    else bench.setChat('')
  }
  const workspaceRelease = useWorkspaceRelease(workspace?.root ?? null)
  useReleaseNotifications(workspaceRelease.status)
  const threadCwd = harness.currentThread?.cwd ?? null
  const resolvedThreadHeaderActions = plugins.resolvedThreadHeaderActions({
    provider: localProvider,
    threadId: harness.selectedThreadId,
    threadCwd,
    workspaceRoot: workspace?.root ?? null,
  })
  const resolvedPluginTabs = plugins.resolvedTabs({
    provider: localProvider,
    threadId: harness.selectedThreadId,
    threadCwd,
    workspaceRoot: workspace?.root ?? null,
  })
  const resolvedNewThreadPanels = plugins.resolvedNewThreadPanels({
    provider: localProvider,
    threadId: harness.selectedThreadId,
    threadCwd,
    workspaceRoot: workspace?.root ?? null,
  })
  const resolvedComposerActions = plugins.resolvedComposerActions({
    provider: localProvider,
    threadId: harness.selectedThreadId,
    threadCwd,
    workspaceRoot: workspace?.root ?? null,
  })
  async function sendComposerMessage(threadId: string, input: UserInput[], mode: 'interject' | 'queue', references?: MessageReference[], titleSource?: string, delayed = false) {
    const submittedDraft = queuedComposerDraftsRef.current[threadId]
    const cloud = threadId.startsWith('superbot:')
    const prepared = cloud ? { input, projectId: null } : await prepareProjectInput(projectDocs, threadId, input)
    if (!delayed && selectedThreadRef.current !== threadId) throw new Error('会话已切换，消息未发送；请回到来源会话继续')
    scrollRequestSequence.current += 1
    setScrollToLatestRequest({ threadId, sequence: scrollRequestSequence.current })
    if (cloud) {
      const content = input.filter(item => item.type === 'text').map(item => item.text).join('\n')
      await harness.superbot.send(threadId, content, harness.superbot.settingsForThread(threadId), submittedDraft?.attachments.map(file => file.path), mode)
    } else await harness.sendMessage(prepared.input, mode, references, titleSource, threadId)
    const targetId = draftReplacementIdsRef.current[threadId] ?? threadId
    if (submittedDraft) setConsumedComposerDrafts((current) => ({ ...current, [targetId]: submittedDraft }))
    if (sameComposerDraft(queuedComposerDraftsRef.current[targetId], submittedDraft)) {
      const empty: ComposerDraft = { text: '', collapsedPastes: [], attachments: [] }
      queuedComposerDraftsRef.current = { ...queuedComposerDraftsRef.current, [targetId]: empty }
      composerDraftWriterRef.current?.update(targetId, empty)
      harness.setThreadDraftContent(targetId, false)
      setComposerDrafts((current) => ({ ...current, [targetId]: empty }))
    }
    // 绑定后的消息发送成功：pending → locked，归属固定。
    try {
      if (prepared.projectId) {
        await projectDocs.lockThreadBinding(targetId)
        if (selectedThreadRef.current === targetId) await projectBinding.reload()
      }
    } catch (error) {
      // 消息已经发送，仍让 Composer 消耗草稿，避免用户重复发送。
      harness.notify('消息已发送，但项目绑定尚未锁定。', 'warning', error)
    }
  }
  const delayedSend = useDelayedSend(async (threadId, message) => {
    if (codexUpdate.updating) throw new Error('应用正在更新，草稿已保留')
    if (!sameComposerDraft(queuedComposerDraftsRef.current[threadId], message.draft)) throw new Error('草稿已变更，请重新设置延迟发送')
    await sendComposerMessage(threadId, message.input, message.mode, message.references, message.titleSource, true)
  }, (threadId, error) => harness.notify('延迟发送失败，草稿已保留', 'error', error, { threadId }))
  const delayedSendThreadIds = useMemo(() => Object.fromEntries(
    Object.entries(delayedSend.pending).map(([threadId, job]) => [threadId, !job.sending]),
  ), [delayedSend.pending])
  const projectCard = useMemo(() => {
    const binding = projectBinding.binding
    if (!binding || binding.phase !== 'pending' || !projectBinding.project) return null
    return {
      projectId: binding.projectId, name: projectBinding.project.name, seq: null,
      content: projectBindingNotice(projectBinding.project.name),
    }
  }, [projectBinding.binding, projectBinding.project])
  const resolvedTurnActions = plugins.resolvedTurnActions({
    provider: localProvider,
    threadId: harness.selectedThreadId,
    threadCwd,
    workspaceRoot: workspace?.root ?? null,
  })
  const conversationBanners = plugins.resolvedConversationBanners({
    provider: localProvider, threadId: harness.selectedThreadId, threadCwd, workspaceRoot: workspace?.root ?? null,
  })
  const resolvedComposerCompletions = plugins.resolvedComposerCompletions({
    provider: localProvider,
    threadId: harness.selectedThreadId,
    threadCwd,
    workspaceRoot: workspace?.root ?? null,
  })
  const resolvedQuickActions = plugins.resolvedQuickActions({
    provider: localProvider,
    threadId: harness.selectedThreadId,
    threadCwd,
    workspaceRoot: workspace?.root ?? null,
  })
  const resolvedQuickCommands = plugins.resolvedQuickCommands({
    provider: localProvider,
    threadId: harness.selectedThreadId,
    threadCwd,
    workspaceRoot: workspace?.root ?? null,
  })
  useEffect(() => {
    return archiveStore.subscribe(() => {
      const request = archiveStore.getState().selectRequest
      if (request) setTab(request.view === 'chat' ? 'chat' : 'builtin.project-doc:projects')
    })
  }, [])
  const codexConversation = harness.selectedProvider === 'codex'
  const threadHeaderActions = superbotConversation ? [] : resolvedThreadHeaderActions
  const pluginTabs = superbotConversation ? [] : resolvedPluginTabs
  const newThreadPanels = superbotConversation ? [] : resolvedNewThreadPanels
  const composerActions = superbotConversation ? [] : resolvedComposerActions
  const quickActions = resolvedQuickActions
  const quickCommands = resolvedQuickCommands
  const selectedPluginTab = pluginTabs.find((entry) => pluginTabKey(entry.pluginId, entry.contribution.id) === tab) ?? null
  const tabFocusable = conversationTabSupportsFocus(selectedPluginTab?.contribution ?? null)
  const tabFocused = focusedTab === tab && tabFocusable
  const composerCollapseKey = `${harness.selectedThreadId ?? 'none'}:${tab}`
  const { collapsible: composerCollapsible, visible: composerVisible } = conversationComposerState(tab, harness.viewMode === 'active', selectedPluginTab?.contribution ?? null, Boolean(collapsedComposerKeys[composerCollapseKey]))
  const composerCollapsed = composerCollapsible && Boolean(collapsedComposerKeys[composerCollapseKey])
  const quickPanelBottom = resolveQuickPanelAnchor(composerVisible, quickActionBottom)
  const quickPanelsVisible = shouldShowQuickPanels(Boolean(harness.currentThread && harness.viewMode === 'active'), composerVisible)

  useEffect(() => {
    if (!CORE_TABS.has(tab) && !selectedPluginTab) {
      setTab('chat')
      setFocusedTab(null)
    }
  }, [selectedPluginTab, tab])
  const orderedTabIds = orderConversationTabs(
    [...CORE_TABS.keys(), ...pluginTabs.map((entry) => pluginTabKey(entry.pluginId, entry.contribution.id))],
    tabOrder,
  )
  const ctrlPressed = useModifierKey('Control')
  const latestTurn = harness.currentDetail?.turns.at(-1) ?? null
  const threadCost = useThreadCreditUsage({
    threadId: harness.selectedThreadId,
    enabled: codexConversation && harness.phase === 'ready',
    working: harness.isCurrentWorking,
    turnId: latestTurn?.id ?? null,
    completedAt: latestTurn?.completedAt ?? null,
  })
  const relayCost = useRelayChildCost(
    harness.currentThread, harness.threads, harness.workingThreadIds,
    harness.phase === 'ready' && harness.conversationStats.items.some(item => item.id === 'usd' && item.visible),
    latestTurn?.completedAt ?? null,
  )
  const syncedThreadSettingsRef = useRef(new Map<string, string>())

  useEffect(() => {
    const threadId = harness.selectedThreadId
    const threadSettings = harness.currentDetail?.threadSettings
    if (!codexConversation || !threadId || !threadSettings) return
    const signature = JSON.stringify(threadSettings)
    if (syncedThreadSettingsRef.current.get(threadId) === signature) return
    syncedThreadSettingsRef.current.set(threadId, signature)
    codex.syncThreadSettings(threadId, threadSettings)
  }, [codex.syncThreadSettings, codexConversation, harness.currentDetail?.threadSettings, harness.selectedThreadId])

  useLayoutEffect(() => {
    const column = inputColumnRef.current
    const card = column?.querySelector<HTMLElement>('[data-composer-card]')
    if (!column || !card) {
      setQuickActionBottom(undefined)
      return undefined
    }
    const update = () => setQuickActionBottom(Math.max(0, Math.round(window.innerHeight - card.getBoundingClientRect().bottom)))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(column)
    observer.observe(card)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [harness.selectedThreadId, harness.viewMode, tab])

  useEffect(() => {
    void runtime.getAppState(CONVERSATION_TAB_ORDER_KEY)
      .then((saved) => {
        const next = parseConversationTabOrder(saved)
        tabOrderRef.current = next
        setTabOrder(next)
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    if (focusedTab && (!tabFocusable || focusedTab !== tab)) setFocusedTab(null)
  }, [focusedTab, tab, tabFocusable])

  useEffect(() => {
    void runtime.setWindowTheme(harness.appearance.theme).catch(() => undefined)
  }, [harness.appearance.theme])

  const runAction = useCallback((actionId: HarnessActionId) => {
    const threadIndex = threadIndexForAction(actionId)
    if (threadIndex !== null) {
      const threadId = visibleThreadIds[threadIndex]
      if (threadId) { setNotificationsOpen(false); void harness.selectThread(threadId, 'keyboard-shortcut') }
      return
    }
    if (nativeAgents.selected && (actionId === 'composer.focus' || tabIndexForAction(actionId) !== null)) nativeAgents.close()
    const tabIndex = tabIndexForAction(actionId)
    if (tabIndex !== null) {
      const tabId = orderedTabIds[tabIndex]
      if (tabId) {
        setTab(tabId)
        setFocusedTab(null)
      }
      return
    }
    if (actionId === 'thread.new') { setNotificationsOpen(false); void harness.createThread(harness.newThreadProvider) }
    else if (actionId === 'sidebar.toggle') harness.setSidebarCollapsed(!harness.navigation.sidebarCollapsed)
    else if (actionId === 'composer.focus') {
      setNotificationsOpen(false)
      if (focusTarget === 'composer') {
        setConversationFocusRequest((current) => current + 1)
        setFocusTarget('conversation')
      } else {
        setComposerFocusRequest((current) => current + 1)
        setFocusTarget('composer')
      }
    }
    else if (actionId === 'tab.focus.toggle' && tabFocusable && !notificationsOpen) {
      setFocusedTab((current) => current === tab ? null : tab)
    }
  }, [harness.createThread, harness.navigation.sidebarCollapsed, harness.newThreadProvider, harness.selectThread, harness.setSidebarCollapsed, orderedTabIds, tab, tabFocusable, visibleThreadIds, notificationsOpen, focusTarget, nativeAgents.selected, nativeAgents.close])

  useEffect(() => {
    if (settingsOpen || pluginsOpen || mode === 'team') return undefined
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return
      const actionId = actionForShortcut(event, harness.keyboard.actionShortcuts)
      if (!actionId) return
      event.preventDefault()
      runAction(actionId)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [harness.keyboard.actionShortcuts, pluginsOpen, runAction, settingsOpen, mode])

  const previewConversationTabDrop = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = tabDragRef.current
    if (!drag) return
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return
    if (!drag.moved) {
      drag.moved = true
      setDraggedTab(drag.id)
    }
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-conversation-tab-id]')
    const targetId = target?.dataset.conversationTabId
    if (!target || !targetId || drag.id === targetId) return
    const bounds = target.getBoundingClientRect()
    const edge = event.clientX < bounds.left + bounds.width / 2 ? 'before' : 'after'
    if (tabDrop?.id === targetId && tabDrop.edge === edge) return
    const base = drag.preview ?? orderedTabIds
    const next = reorderConversationTabs(base, drag.preview ?? tabOrder, drag.id, targetId, edge)
    drag.preview = next
    setTabOrder(next)
    setTabDrop({ id: targetId, edge })
  }

  const finishConversationTabDrag = (event: ReactPointerEvent<HTMLButtonElement>, commit: boolean) => {
    const drag = tabDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (drag.moved) {
      suppressTabClickRef.current = true
      window.setTimeout(() => { suppressTabClickRef.current = false }, 0)
      const next = commit && drag.preview ? drag.preview : tabOrderRef.current
      tabOrderRef.current = next
      setTabOrder(next)
      if (commit && drag.preview) void runtime.setAppState(CONVERSATION_TAB_ORDER_KEY, JSON.stringify(next)).catch(() => undefined)
    }
    tabDragRef.current = null
    setDraggedTab(null)
    setTabDrop(null)
  }

  useDesktopAssistantHost({ harness, codex, onMutate: mutateAssistantSession }, petVisible)

  if (harness.phase === 'loading') return <LaunchScreen label="正在连接本机 Codex App Server…" />
  if (harness.phase === 'error') {
    return (
      <div className="boot-error">
        <div className="boot-error-mark"><Bot size={26} /></div>
        <h1>无法启动 Codex Harness</h1>
        <p>{harness.bootError}</p>
        <button type="button" onClick={() => window.location.reload()}><RotateCw size={15} />重新连接</button>
      </div>
    )
  }

  const handleNotificationAction = async (action: NotificationAction) => {
    if (action.kind === 'codex-provider-restore') {
      await restoreCodexProvider()
      return
    }
    if (action.kind === 'thread') return navigation.openThread(action.target)
    selectMode('conversation')
    if (action.kind === 'release-log') {
      await runtime.openReleaseLog(action.target, action.runId)
    } else {
      const notice = archiveStore.getState().notices[action.target]
      if (notice?.kind === 'pending') archiveStore.requestOpen(action.target, notice.draft)
      else archiveStore.requestSelect(action.target)
      setTab(PROJECT_DOC_TAB_KEY)
      setNotificationsOpen(false)
    }
  }

  const currentQueue = harness.selectedThreadId ? harness.queues[harness.selectedThreadId] ?? [] : []
  const currentSteers = harness.selectedThreadId ? harness.pendingSteers[harness.selectedThreadId] ?? [] : []
  const currentApprovals = harness.selectedThreadId ? harness.approvals[harness.selectedThreadId] ?? [] : []
  const currentActiveTurn = harness.activeTurnId
    ? harness.currentDetail?.turns.find((turn) => turn.id === harness.activeTurnId) ?? null
    : null
  const canMutate = !harness.currentForeignActive && !codexUpdate.updating

  const renderNewThreadPanel = (panel: (typeof newThreadPanels)[number]) => (
    <PluginNewThreadPanel
      key={`${panel.pluginId}:${panel.contribution.id}`}
      panel={panel}
      props={{
        provider: localProvider,
        threadId: harness.selectedThreadId,
        threadCwd,
        workspaceRoot: workspace?.root ?? null,
        isNewThread: harness.isCurrentNewDraft,
        allowAutomaticModelSelection: codex.overrideRadarModel === false,
        models: codex.models,
        settings: codex.settingsForThread(harness.selectedThreadId),
        disabled: codex.loading || !harness.selectedThreadId || !canMutate || harness.busy.composer || harness.isCurrentWorking,
        onSettingsChange: (patch) => harness.selectedThreadId
          ? codex.updateThreadSettings(harness.selectedThreadId, patch, false)
          : undefined,
        onWorkspaceChange: (workspaceRoot) => harness.selectedThreadId
          ? void harness.changeThreadWorkspace(harness.selectedThreadId, workspaceRoot)
          : undefined,
      }}
    />
  )

  // 把插件的 turnActions 渲染进每个 agent turn 的操作行右侧（如「归档到项目」）。
  // items 截至该 turn（含），避免把该 turn 之后的内容也归档进去。
  const allItems = harness.currentDetail?.items ?? []
  const renderTurnActions = resolvedTurnActions.length === 0 ? undefined : (turnId: string) => {
    let endIndex = allItems.length
    for (let index = allItems.length - 1; index >= 0; index -= 1) {
      if (allItems[index].turnId === turnId) { endIndex = index + 1; break }
    }
    const itemsUpToTurn = allItems.slice(0, endIndex)
    return (
      <>
        {resolvedTurnActions.map((action) => (
          <PluginTurnAction
            key={`${action.pluginId}:${action.contribution.id}`}
            action={action}
            props={{
              provider: localProvider,
              threadId: harness.selectedThreadId,
              threadCwd,
              workspaceRoot: workspace?.root ?? null,
              items: itemsUpToTurn,
              turnId,
              checkoutRoot: harness.currentThread?.cwd ?? null,
              disabled: !canMutate,
            }}
          />
        ))}
      </>
    )
  }

  async function mutateAssistantSession(session: AssistantSession, action: AssistantMutation) {
    if (action !== 'archive') {
      await harness.setThreadPinned(session.id, action === 'pin')
      return
    }
    if (!composerDraftsRestored) throw new Error('草稿状态尚未恢复，请稍后重试。')
    const draft = queuedComposerDraftsRef.current[session.id]
    if (draft && composerDraftHasContent(draft)) throw new Error('会话有未发送草稿。')
    if (harness.workingThreadIds[session.id] || harness.waitingThreadIds[session.id] || harness.queues[session.id]?.length) {
      throw new Error('会话仍在运行、等待回复或有排队消息。')
    }
    if (session.provider === 'claude' && (await runtime.readClaudeSessionStatus(session.id, session.cwd)).active) {
      throw new Error('Claude 会话仍在运行。')
    }
    if (session.provider === 'superbot') {
      const snapshot = await harness.superbot.read(session.id)
      if (snapshot.pending.task_id || snapshot.pending.queued_tasks?.length || snapshot.session.read_only) {
        throw new Error('Superbot 会话仍有任务或处于只读状态。')
      }
    }
    await harness.archiveThread(session.id, true)
  }

  return (
    <div
      className="app-shell"
      data-flavor={flavor}
      data-interface-mode={mode} data-work-chat={workChat || undefined}
      data-theme={harness.appearance.theme}
      data-tab-focused={(mode === 'conversation' && tabFocused) || undefined}
      style={{
        '--h-navigation-font-offset': `${harness.appearance.fontSizes.navigation - DEFAULT_FONT_SIZES.navigation}px`,
        '--h-conversation-font-offset': `${harness.appearance.fontSizes.conversation - DEFAULT_FONT_SIZES.conversation}px`,
        '--h-settings-font-offset': `${harness.appearance.fontSizes.settings - DEFAULT_FONT_SIZES.settings}px`,
        '--h-plugin-font-offset': `${harness.appearance.fontSizes.plugins - DEFAULT_FONT_SIZES.plugins}px`,
        '--h-sidebar-width': `${harness.navigation.sidebarCollapsed ? 0 : harness.navigation.sidebarWidth}px`,
      } as CSSProperties}
    >
      <div className="native-titlebar-drag-region" data-tauri-drag-region />
      {teamVisited && <div className="native-team-surface" hidden={mode !== 'team'}>
        <Suspense fallback={<div className="team-mode-loading">正在加载学习空间…</div>}><Workbench bench={bench} chatId={workChat ? bench.chat : undefined} visible={mode === 'team' && !workChat}
          service={teams}
          sidebarWidth={harness.navigation.sidebarWidth}
          onSwitchView={leaveWorkbench}
          workspaces={harness.workspaces}
          initialWorkspace={workspace?.root ?? harness.selectedWorkspaceRoot}
          onSettings={() => { setPluginsOpen(false); setSettingsOpen('appearance') }}
        /></Suspense>
      </div>}
      <Sidebar
        onSwitchView={enterWorkbench}
        workspaces={harness.workspaces}
        threads={ordinaryThreads}
        threadRoots={harness.threadRoots}
        threadStates={harness.threadStates}
        workingThreadIds={harness.workingThreadIds}
        waitingThreadIds={harness.waitingThreadIds}
        delayedSendThreadIds={delayedSendThreadIds}
        selectedThreadId={harness.selectedThreadId}
        viewMode={harness.viewMode}
        navigationLayout={harness.navigation.layout}
        threadSort={harness.navigation.sort}
        workspaceSort={harness.navigation.workspaceSort}
        manualThreadOrder={harness.navigation.manualThreadOrder}
        sidebarUnpinnedCount={harness.navigation.sidebarUnpinnedCount}
        pinnedThreadIds={harness.navigation.pinnedThreadIds}
        pinnedWorkspaceRoots={harness.navigation.pinnedWorkspaceRoots}
        sidebarWidth={harness.navigation.sidebarWidth}
        sidebarCollapsed={harness.navigation.sidebarCollapsed}
        sidebarListSplitRatio={harness.navigation.sidebarListSplitRatio}
        creatingThread={Boolean(harness.busy.createThread)}
        archivingOldThreads={Boolean(harness.busy.archiveOldThreads)}
        onSelectThread={(threadId) => { nativeAgents.close(); setNotificationsOpen(false); void harness.selectThread(threadId, 'sidebar') }}
        onSelectWorkspace={harness.setSelectedWorkspaceRoot}
        onArchiveOldThreads={() => void harness.archiveOldThreads()}
        onNewThread={(provider) => { setNotificationsOpen(false); void harness.createThread(provider) }}
        onNewRelayThread={(provider) => { setNotificationsOpen(false); void harness.createRelayThread(provider) }}
        newThreadProvider={harness.newThreadProvider}
        onToggleNewThreadProvider={harness.toggleNewThreadProvider}
        claudeStatus={harness.claudeStatus}
        onSearch={(term) => void harness.searchThreads(term)}
        onRefresh={() => void harness.refresh()}
        onViewMode={(mode) => void harness.setViewMode(mode)}
        onNavigationLayout={harness.setNavigationLayout}
        onThreadSort={harness.setThreadSort}
        onWorkspaceSort={harness.setWorkspaceSort}
        onManualThreadOrder={harness.setManualThreadOrder}
        onToggleThreadPinned={harness.toggleThreadPinned}
        onToggleWorkspacePinned={harness.toggleWorkspacePinned}
        onSidebarWidth={harness.setSidebarWidth}
        onSidebarListSplitRatio={harness.setSidebarListSplitRatio}
        onOpenNotifications={() => openNotifications()}
        notificationsOpen={notificationsOpen}
        onOpenSettings={() => { setPluginsOpen(false); setSettingsOpen('appearance') }}
        onOpenPlugins={() => { setSettingsOpen(false); setPluginsOpen(true) }}
        onVisibleThreadOrder={setVisibleThreadIds}
      />
      <SidebarEdgeToggle
        collapsed={harness.navigation.sidebarCollapsed}
        sidebarWidth={harness.navigation.sidebarWidth}
        onToggle={() => harness.setSidebarCollapsed(!harness.navigation.sidebarCollapsed)}
      />
      <NativeAgentContext.Provider value={{ agents: nativeAgents.agents, open: nativeAgents.open }}>
      <main className="main-pane">
        {notificationsOpen && <NotificationCenter store={notifications} currentThreadId={harness.selectedThreadId} selectedId={selectedNotificationId}
          reminderThread={petVisible && harness.currentThread && harness.viewMode === 'active' ? {
            id: harness.currentThread.id, title: threadTitle(harness.currentThread), cwd: harness.currentThread.cwd,
          } : undefined} onBack={() => setNotificationsOpen(false)} onAction={handleNotificationAction} />}
        {personal && mode === 'conversation' && !notificationsOpen && <button className="wb-back" onClick={() => { bench.setChat(harness.selectedThreadId!); selectMode('team') }}>在学习空间打开会话 →</button>}
        <div className="notification-conversation" hidden={notificationsOpen || Boolean(nativeAgents.selected) || (personal && mode === 'conversation')}>
        {nativeAgents.error && localProvider === 'claude' && <div role="alert" className="native-agent-feedback">无法读取子 Agent：{nativeAgents.error}<button type="button" onClick={nativeAgents.refresh}>重试</button></div>}
        <OperationFeedback store={notifications} threadId={harness.selectedThreadId} />
        {superbotConversation && harness.selectedThreadId ? <SuperbotView
          key={harness.selectedThreadId} id={harness.selectedThreadId}
          session={harness.superbot.sessions.find(s => `superbot:${s.id}` === harness.selectedThreadId)}
          snapshot={harness.superbot.snapshots[harness.selectedThreadId]}
          service={harness.superbot} draft={composerDrafts[harness.selectedThreadId]}
          followUpMode={harness.keyboard.followUpMode} onFollowUpModeChange={harness.setFollowUpMode}
          inputColumnRef={inputColumnRef} consumedDraft={consumedComposerDrafts[harness.selectedThreadId]}
          delayedSend={delayedSend.pending[harness.selectedThreadId]}
          onCancelDelayedSend={() => delayedSend.cancel(harness.selectedThreadId!)}
          onScheduleSend={(minutes, input, mode) => {
            const threadId = harness.selectedThreadId!
            const draft = queuedComposerDraftsRef.current[threadId]
            if (draft) delayedSend.schedule(threadId, minutes, { input, mode, draft })
          }}
          codexSettings={codex.settingsForThread(null)}
          pinned={harness.navigation.pinnedThreadIds.includes(harness.selectedThreadId)}
          onTogglePinned={() => harness.toggleThreadPinned(harness.selectedThreadId!)}
          focusRequest={composerFocusRequest} conversationFocusRequest={conversationFocusRequest}
          draftReady={composerDraftsLoaded} sendShortcut={harness.keyboard.sendShortcut}
          onArchive={archived => archived ? harness.archiveThread(harness.selectedThreadId!) : harness.unarchiveThread(harness.selectedThreadId!)}
          onDraft={draft => stageAsyncDraft(harness.selectedThreadId!, draft)}
        /> : harness.currentThread ? (
          <Fragment key={harness.draftOrigins?.[harness.currentThread.id] ?? harness.currentThread.id}>
            <ConversationHeader
              study={workChat ? { title: studyEntry?.title ?? '学习对话', onBack: () => bench.setChat('') } : undefined}
              thread={harness.currentThread}
              workspace={workspace}
              gitContextResolved={harness.threadGitCwds[harness.currentThread.id] === harness.currentThread.cwd}
              archived={harness.viewMode === 'archived'}
              isWorking={harness.isCurrentWorking}
              pinned={harness.navigation.pinnedThreadIds.includes(harness.currentThread.id)}
              workspaceChanging={Boolean(harness.busy.threadWorkspace || harness.busy.workspaceRouter)}
              automaticWorkspace={harness.automaticWorkspace}
              canChangeWorkspace={canMutate && !harness.isCurrentWorking && harness.viewMode !== 'archived'}
              projectName={projectBinding.project?.name ?? null}
              onOpenProject={() => {
                const projectId = projectBinding.binding?.projectId
                if (!projectId) return
                archiveStore.requestSelect(projectId)
                setTab(PROJECT_DOC_TAB_KEY)
              }}
              onRename={(name) => void harness.renameThread(harness.currentThread!.id, name)}
              onArchive={() => void harness.archiveThread(harness.currentThread!.id)}
              onUnarchive={() => void harness.unarchiveThread(harness.currentThread!.id)}
              onTogglePinned={() => harness.toggleThreadPinned(harness.currentThread!.id)}
              onOpenThread={(threadId) => void harness.openThread(threadId)}
              onChooseWorkspace={() => {
                const threadId = harness.currentThread!.id
                void harness.chooseWorkspace().then((selected) => selected
                  ? harness.changeThreadWorkspace(threadId, selected.checkoutRoot)
                  : undefined)
              }}
              headerActions={threadHeaderActions.map((action) => (
                <PluginThreadHeaderAction
                  key={`${action.pluginId}:${action.contribution.id}`}
                  action={action}
                  props={{
                    provider: localProvider,
                    threadId: harness.selectedThreadId,
                    threadCwd,
                    workspaceRoot: workspace?.root ?? null,
                    disabled: !threadCwd,
                  }}
                />
              ))}
            />
            {harness.viewMode === 'active' && <ConversationReminders store={notifications}
              thread={{ id: harness.currentThread.id, title: threadTitle(harness.currentThread), cwd: harness.currentThread.cwd }} />}
            {!workChat && <div className="tab-bar">
              <div className="thread-tabs">
                {orderedTabIds.map((tabId, tabIndex) => {
                  const coreTab = CORE_TABS.get(tabId)
                  const contribution = coreTab ? undefined : pluginTabs.find(
                    (candidate) => pluginTabKey(candidate.pluginId, candidate.contribution.id) === tabId,
                  )?.contribution
                  const tabDefinition = coreTab ?? contribution
                  if (!tabDefinition) return null
                  const { label, icon: Icon = MessageSquareText } = tabDefinition
                  return (
                    <button
                      key={tabId}
                      type="button"
                      data-conversation-tab-id={tabId}
                      className={`${tab === tabId ? 'active' : ''}${draggedTab === tabId ? ' dragging' : ''}${tabDrop?.id === tabId && draggedTab !== tabId ? ` drop-${tabDrop.edge}` : ''}`}
                      onClick={(event) => {
                        if (suppressTabClickRef.current) event.preventDefault()
                        else setTab(tabId)
                      }}
                      onPointerDown={(event) => {
                        if (event.button !== 0) return
                        tabOrderRef.current = tabOrder
                        tabDragRef.current = { id: tabId, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, moved: false, preview: null }
                        event.currentTarget.setPointerCapture(event.pointerId)
                      }}
                      onPointerMove={previewConversationTabDrop}
                      onPointerUp={(event) => finishConversationTabDrag(event, true)}
                      onPointerCancel={(event) => finishConversationTabDrag(event, false)}
                      title={`拖动调整“${label}”的位置`}
                    >
                      <NumberBadge number={tabIndex + 1} visible={ctrlPressed && tabIndex < 9} />
                      <Icon size={15} />{label}
                    </button>
                  )
                })}
              </div>
              <div className="notification-tab-tools">
              <button type="button" className="notification-bell" aria-label="打开通知中心" title="通知中心" onClick={() => openNotifications()}><Bell size={16} /></button>
              <span className={`connection-state ${codexConversation ? '' : 'claude'}`}><span />{codexConversation ? '本机 App Server' : 'Claude · Agent SDK'}</span>
              </div>
            </div>}

            {tab === 'chat' ? (
              <ConversationView
                studyLabel={studyLabel}
                threadId={harness.currentThread.id}
                relay={harness.currentThread.harnessRelay === true}
                provider={localProvider}
                items={harness.currentDetail?.items ?? []}
                turns={harness.currentDetail?.turns ?? []}
                cwd={harness.currentThread.cwd}
                approvals={currentApprovals}
                questionNavigation={questionNavigation}
                sendShortcut={harness.keyboard.sendShortcut}
                workspace={workspace}
                workspaces={harness.workspaces}
                workspaceChanging={Boolean(harness.busy.threadWorkspace || harness.busy.workspaceRouter)}
                automaticWorkspace={harness.automaticWorkspace}
                initialScrollTop={conversationScrollPositions.current[harness.currentThread.id] ?? null}
                scrollToLatestRequest={scrollToLatestRequest?.threadId === harness.currentThread.id ? scrollToLatestRequest.sequence : 0}
                hasOlderTurns={Boolean(harness.currentDetail?.nextTurnsCursor)}
                loadingOlderTurns={Boolean(harness.busy.olderTurns)}
                onAnswerApproval={(request, decision) => harness.answerApproval(request, decision)}
                onLoadOlderTurns={() => void harness.loadOlderTurns()}
                onScrollPosition={(scrollTop) => { conversationScrollPositions.current[harness.currentThread!.id] = scrollTop }}
                onWorkspaceChange={(workspaceRoot) => harness.selectedThreadId
                  ? void harness.changeThreadWorkspace(harness.selectedThreadId, workspaceRoot)
                  : undefined}
                onChooseWorkspace={() => {
                  const threadId = harness.selectedThreadId
                  void harness.chooseWorkspace().then((selected) => selected && threadId
                    ? harness.changeThreadWorkspace(threadId, selected.checkoutRoot)
                    : undefined)
                }}
                onForkTurn={!workChat && harness.capabilities.fork && (codexConversation || !harness.currentThread.harnessRelay) && canMutate && !harness.isCurrentWorking ? (turnId) => void harness.forkThreadAtTurn(turnId) : undefined}
                forkingTurnId={harness.forkingTurnId}
                onOpenThread={(threadId) => void harness.openThread(threadId)}
                agentApprovalCounts={codexConversation ? Object.fromEntries(Object.entries(harness.approvals).map(([threadId, requests]) => [threadId, requests.length])) : {}}
                activeTurnIds={codexConversation ? harness.activeTurnIds : {}}
                onInterruptAgent={codexConversation ? (threadId) => void harness.interruptAgentThread(threadId) : undefined}
                newThreadHeader={newThreadPanels.filter((panel) => panel.contribution.placement === 'header').map(renderNewThreadPanel)}
                newThreadPanels={codexConversation && codexUpdate.loading ? null : codexConversation && codexUpdate.visible && codexUpdate.status ? (
                  <CodexUpdatePanel
                    status={codexUpdate.status}
                    updating={codexUpdate.updating}
                    updateStage={codexUpdate.updateStage}
                    error={codexUpdate.error}
                    onInstall={() => void codexUpdate.install()}
                    onDefer={codexUpdate.defer}
                    onSkip={() => void codexUpdate.skip()}
                  />
                ) : newThreadPanels.filter((panel) => panel.contribution.placement !== 'header').map(renderNewThreadPanel)}
                rawMode={rawMode}
                rawOverrides={rawOverrides}
                onRawOverrideToggle={toggleRawOverride}
                working={harness.isCurrentWorking}
                workingTurnId={currentActiveTurn?.id ?? null}
                backgroundWorking={harness.isCurrentBackgroundWorking}
                pendingSteers={currentSteers}
                workingStartedAt={turnStartedAtMilliseconds(localProvider, currentActiveTurn?.startedAt ?? null)}
                banners={<>
                  {harness.currentThread.harnessRelay && <RelayWorkerCards parent={harness.currentThread.id}
                    tasks={asyncPrefill.relayTasks} sessions={harness.superbot.sessions} refresh={harness.superbot.refresh} />}
                  {harness.currentThread.harnessRelay && <RelayChildQuestions parent={harness.currentThread}
                    threads={harness.threads} approvals={harness.approvals} details={harness.details}
                    activeTurnIds={harness.activeTurnIds} steers={harness.pendingSteers}
                    sendShortcut={harness.keyboard.sendShortcut} onAnswer={harness.answerApproval} />}
                  <AsyncWaitApprovals threadId={harness.selectedThreadId ?? ''} />
                  {asyncPrefill.error && <p role="alert">异步结果预填失败：{asyncPrefill.error}</p>}
                  {asyncPrefill.tasks.filter(task => task.threadId === harness.selectedThreadId).map(task => <div key={task.id} className="async-wait-panel">「{task.title}」已结束，结果未发送。{' '}<button type="button" onClick={() => void asyncPrefill.insert(task)}>插入结果到输入框</button></div>)}
                  {harness.currentRoute && <RouterFeedbackCard
                    key={harness.currentRoute.id}
                    record={harness.currentRoute}
                    onFeedback={(accurate, actual) => harness.giveRouteFeedback(harness.currentRoute!.threadId, accurate, actual)}
                    canCorrect={canMutate && !harness.isCurrentWorking && harness.viewMode !== 'archived'}
                    onCorrect={(actual) => harness.correctRouteWorkspace(harness.currentRoute!.threadId, actual)}
                  />}
                  {!workChat && conversationBanners.map((entry) => <PluginConversationBanner key={entry.instanceId + entry.contribution.id} entry={entry} props={{
                    provider: localProvider, threadId: harness.selectedThreadId, threadCwd,
                    workspaceRoot: workspace?.root ?? null, checkoutRoot: harness.currentThread?.cwd ?? null,
                  }} />)}
                </>}
                recap={codexConversation ? harness.currentRecap : null}
                onRawModeToggle={() => setRawMode((current) => !current)}
                onContinueAfterFailure={codexConversation && canMutate && harness.currentThread?.canAcceptDirectInput !== false ? () => void harness.continueAfterFailure() : undefined}
                continueDisabled={Boolean(harness.busy.composer)}
                conversationFocusRequest={conversationFocusRequest}
                renderTurnActions={workChat ? undefined : renderTurnActions}
              />
            ) : null}
            <RetainedTab active={tab === ASYNC_WAIT_TAB_KEY}>
              <AsyncWaitPanel
                threadId={harness.currentThread.id}
                view="page"
                onOpenThread={(id) => { setTab('chat'); void harness.selectThread(id) }}
              />
            </RetainedTab>
            <RetainedTab active={tab === ROUTER_TAB_KEY}>
              <RouterSettings models={codex.models} workspaces={harness.workspaces} initialSection="workspaces" standalone />
            </RetainedTab>
            <RetainedTab active={tab === RELAY_TAB_KEY}>
              <Suspense fallback={null}>
                <RelayWorkflow />
              </Suspense>
            </RetainedTab>
            {pluginTabs.map((entry) => (
              <RetainedTab key={`${entry.instanceId}:${entry.contribution.id}`} active={selectedPluginTab === entry}>
                <PluginTabBoundary
                  tab={entry}
                  props={{
                    provider: localProvider,
                    threadId: harness.selectedThreadId,
                    threadCwd,
                    workspaceRoot: workspace?.root ?? null,
                    turns: harness.currentDetail?.turns ?? [],
                    hasEarlierTurns: Boolean(harness.currentDetail?.nextTurnsCursor),
                    items: harness.currentDetail?.items ?? [],
                    workspaces: harness.workspaces,
                    threads: harness.threads,
                  }}
                />
              </RetainedTab>
            ))}

            {harness.viewMode === 'active' && composerCollapsible && composerCollapsed && (
              <div className="composer-collapsed-handle">
                <button
                  className="composer-collapse-toggle collapsed"
                  type="button"
                  onClick={() => setCollapsedComposerKeys((current) => ({ ...current, [composerCollapseKey]: false }))}
                  aria-label="展开对话输入框"
                  title="展开对话输入框"
                >
                  <ChevronUp size={12} />
                </button>
              </div>
            )}

            {composerVisible && (
              <div className="input-column" ref={inputColumnRef}>
                {harness.selectedThreadId && (
                  <DelegationReturnCard
                    runs={pendingReturnRuns}
                    agentRuns={agentRuns}
                    onInjectDraft={injectDraft}
                  />
                )}
                {!workChat && harness.selectedThreadId && boundProjectId && (
                  <ProjectDocApprovalCards
                    projectDoc={projectDocs}
                    projectId={boundProjectId}
                    onOpenProject={(request) => {
                      setPendingProjectConflict(request?.conflict ?? null)
                      setTab(PROJECT_DOC_TAB_KEY)
                    }}
                  />
                )}
                {!workChat && tab === 'chat' && <AsyncWaitPanel
                  threadId={harness.currentThread.id}
                  view="dock"
                  onOpenTasks={() => setTab(ASYNC_WAIT_TAB_KEY)}
                />}
                <QueueDock
                  queue={currentQueue}
                  pendingSteers={currentSteers}
                  working={harness.isCurrentWorking}
                  canMutate={canMutate}
                  busy={harness.busy}
                  onEdit={(id, text) => void harness.editQueue(id, text)}
                  onRemove={(id) => void harness.removeQueue(id)}
                  onPromote={(queue) => void harness.promoteQueue(queue)}
                  onStart={() => void harness.startQueue()}
                />
                {composerDraftsLoaded && <Composer
                  studyLabel={studyLabel}
                  key={harness.draftOrigins?.[harness.currentThread.id] ?? harness.currentThread.id}
                  provider={localProvider}
                  relay={harness.currentThread.harnessRelay === true}
                  threadId={harness.currentThread.id}
                  onMessageAccepted={harness.onMessageAccepted}
                  initialDraft={composerDrafts[harness.currentThread.id]}
                  consumedDraft={consumedComposerDrafts[harness.currentThread.id]}
                  projectCard={projectCard}
                  onProjectCardDismissed={() => {
                    void projectBinding.unbind().catch((error) => {
                      harness.notify(`无法解除项目绑定`, 'error', error)
                    })
                  }}
                  disabled={codexUpdate.updating || harness.currentForeignActive || Boolean(harness.busy.composer)}
                  working={harness.isCurrentWorking}
                  foreignActive={harness.currentForeignActive}
                  onTakeOver={harness.canTakeOverCurrentThread ? () => void harness.takeOverThread() : undefined}
                  takingOver={harness.busy.takeover}
                  busy={codexUpdate.updating || Boolean(harness.busy.composer || harness.busy.stop)}
                  contextUsage={harness.currentTokenUsage}
                  workspaceRoot={harness.currentThread?.cwd ?? workspace?.root ?? null}
                  sendShortcut={harness.keyboard.sendShortcut}
                  focusRequest={composerFocusRequest}
                  autoFocus={!composerCollapsible}
                  models={codexConversation ? codex.models : []}
                  settings={codex.settingsForThread(harness.selectedThreadId)}
                  claudeModels={harness.claudeModels}
                  claudeSettings={harness.selectedProvider === 'claude' ? harness.claudeSettingsForThread(harness.selectedThreadId) : undefined}
                  rawMode={rawMode}
                  followUpMode={harness.keyboard.followUpMode}
                  settingsDisabled={codexConversation ? codex.loading || codexUpdate.updating : false}
                  onSettingsChange={(patch) => codexConversation && harness.selectedThreadId ? codex.updateThreadSettings(harness.selectedThreadId, patch) : undefined}
                  onClaudeSettingsChange={(patch) => harness.selectedProvider === 'claude' && harness.selectedThreadId
                    ? harness.updateClaudeSettings(harness.selectedThreadId, patch)
                    : undefined}
                  onFollowUpModeChange={harness.setFollowUpMode}
                  delayedSend={delayedSend.pending[harness.currentThread.id]}
                  onCancelDelayedSend={() => delayedSend.cancel(harness.currentThread!.id)}
                  onScheduleSend={(minutes, input, mode, references, titleSource) => {
                    const threadId = harness.currentThread!.id
                    const draft = queuedComposerDraftsRef.current[threadId]
                    if (draft) delayedSend.schedule(threadId, minutes, { input, mode, references, titleSource, draft })
                  }}
                  onSend={(input, mode, references, titleSource) => sendComposerMessage(harness.currentThread!.id, input, mode, references, titleSource)}
                  onCommand={(command) => {
                    if (command.name === 'raw') setRawMode((current) => !current)
                    else if (command.name === 'new') runAction('thread.new')
                    else if (command.name === 'reset') return harness.resetThread()
                    else if (command.name === 'handover') return handover.runHandover()
                    else if (command.name === 'model' && codexConversation && harness.selectedThreadId) void codex.updateThreadSettings(harness.selectedThreadId, { model: command.model })
                    else if (command.name === 'model' && harness.selectedProvider === 'claude' && harness.selectedThreadId) void harness.updateClaudeSettings(harness.selectedThreadId, { model: command.model })
                    else if (command.name === 'reasoning' && codexConversation && harness.selectedThreadId) void codex.updateThreadSettings(harness.selectedThreadId, { effort: command.effort })
                    else if (command.name === 'reasoning' && harness.selectedProvider === 'claude' && harness.selectedThreadId) void harness.updateClaudeSettings(harness.selectedThreadId, { effort: command.effort })
                    else if (command.name === 'permissions' && codexConversation && harness.selectedThreadId) void codex.updateThreadSettings(harness.selectedThreadId, { approvalPolicy: command.approvalPolicy })
                  }}
                  onStop={harness.stopTurn}
                  onCollapse={composerCollapsible
                    ? () => setCollapsedComposerKeys((current) => ({ ...current, [composerCollapseKey]: true }))
                    : undefined}
                  actions={workChat ? undefined : (api) => {
                    const actions = composerActions.map((action) => (
                      <PluginComposerAction
                        key={`${action.pluginId}:${action.contribution.id}`}
                        action={action}
                        props={{
                          provider: localProvider,
                          threadId: harness.selectedThreadId,
                          threadCwd,
                          workspaceRoot: workspace?.root ?? null,
                          items: harness.currentDetail?.items ?? [],
                          checkoutRoot: harness.currentThread?.cwd ?? null,
                          ...api,
                        }}
                      />
                    ))
                    if (codexConversation) {
                      const archiveIndex = composerActions.findIndex((action) => action.pluginId === 'builtin.project-doc' && action.contribution.id.endsWith('archive-to-project'))
                      actions.splice(archiveIndex < 0 ? actions.length : archiveIndex + 1, 0,
                        <MemoryButton key="core-memory" service={memory} threadId={harness.selectedThreadId} cwd={harness.currentThread?.cwd ?? null} disabled={api.disabled} />)
                    }
                    return actions
                  }}
                  completionProviders={resolvedComposerCompletions.map((entry) => ({
                    key: `${entry.pluginId}:${entry.contribution.id}`,
                    trigger: entry.contribution.trigger,
                    loadItems: (query) => Promise.resolve(entry.contribution.loadItems(query, {
                      provider: localProvider,
                      threadId: harness.selectedThreadId,
                      threadCwd,
                      workspaceRoot: workspace?.root ?? null,
                    })),
                  }))}
                  onDraftChange={(draft, hasContent) => {
                    const threadId = harness.currentThread!.id
                    queuedComposerDraftsRef.current = { ...queuedComposerDraftsRef.current, [threadId]: draft }
                    composerDraftWriterRef.current?.update(threadId, draft)
                    setComposerDrafts((current) => ({ ...current, [threadId]: draft }))
                    harness.setThreadDraftContent(threadId, hasContent)
                  }}
                />}
                <ConversationStats
                  turns={harness.currentDetail?.turns ?? []}
                  items={harness.currentDetail?.items ?? []}
                  tokenUsage={harness.currentTokenUsage}
                  costUsd={harness.currentCostUsd ?? relayCost?.parentCostUsd}
                  relayChildCost={relayCost?.childCost}
                  creditUsage={threadCost.usage}
                  costStatus={threadCost.status}
                  costUpdatedAt={threadCost.updatedAt}
                  thread={harness.currentThread}
                  workspace={workspace}
                  taskPlan={harness.currentTaskPlan}
                  preferences={harness.conversationStats}
                />
              </div>
            )}
          </Fragment>
        ) : <EmptyState hasWorkspaces={harness.workspaces.length > 0} onNewThread={() => void harness.createThread(harness.newThreadProvider)} onWorkspace={() => void harness.chooseWorkspace()} />}
        </div>
        {!notificationsOpen && nativeAgents.selected && harness.currentThread && <NativeAgentView
          key={`${harness.currentThread.id}:${nativeAgents.selected.id}`} parent={harness.currentThread} agent={nativeAgents.selected}
          pendingApprovals={currentApprovals.length} onBack={nativeAgents.close} />}
      </main>
      {quickPanelsVisible && !nativeAgents.selected && harness.currentThread && (
        <div className="notification-quick-panels" hidden={notificationsOpen}>
          <QuickCommandPanel workspaceRoot={workspace?.root} threadId={harness.selectedThreadId} commands={quickCommands} release={superbotConversation ? undefined : workspaceRelease} anchorBottom={quickPanelBottom} />
          <QuickActionPanel
            actions={quickActions}
            agentRuns={agentRuns}
            anchorBottom={quickPanelBottom}
            disabledReason={superbotConversation ? 'Superbot 没有本机工作区，暂不能启动本机 Agent 任务' : undefined}
            context={{
              provider: localProvider,
              threadId: harness.selectedThreadId,
              threadCwd,
              workspaceRoot: workspace?.root ?? null,
              checkoutRoot: harness.currentThread.cwd,
              disabled: superbotConversation || harness.currentForeignActive,
            }}
          />
        </div>
      )}
      {!notificationsOpen && tab !== RELAY_TAB_KEY && (
        <RelayDock current={harness.currentThread} threads={harness.threads} threadStates={harness.threadStates}
          workingThreadIds={harness.workingThreadIds} waitingThreadIds={harness.waitingThreadIds}
          nativeAgents={localProvider === 'claude' ? nativeAgents.agents : codexAgents} selectedAgentId={nativeAgents.selected?.id}
          nativeParentId={codexAgentParentId}
          onOpenAgent={localProvider === 'claude' ? nativeAgents.open : (threadId) => void harness.openThread(threadId)}
          onBackFromAgent={nativeAgents.close}
          onOpen={(threadId) => { nativeAgents.close(); void harness.selectThread(threadId, 'sidebar') }} />
      )}
      </NativeAgentContext.Provider>
      <HarnessNotificationSources harness={harness} petVisible={petVisible} />
      <HarnessAssistant hideLauncher={petVisible} harness={harness} codex={codex} disabled={harness.phase !== 'ready'}
        pinned={harness.navigation.pinnedThreadIds} onMutate={mutateAssistantSession} />
      {settingsOpen && (
        <Suspense fallback={<div className="dialog-loading">正在加载设置…</div>}><SettingsDialog
          initialPage={settingsOpen}
          codexUpdate={codexUpdate}
          onRestoreCodexProvider={restoreCodexProvider}
          workspaces={harness.workspaces}
          onAddWorkspace={harness.chooseWorkspace}
          onRemoveWorkspace={harness.removeWorkspace}
          sidebarUnpinnedCount={harness.navigation.sidebarUnpinnedCount}
          onSidebarUnpinnedCount={harness.setSidebarUnpinnedCount}
          theme={harness.appearance.theme}
          fontSizes={harness.appearance.fontSizes}
          sendShortcut={harness.keyboard.sendShortcut}
          followUpMode={harness.keyboard.followUpMode}
          actionShortcuts={harness.keyboard.actionShortcuts}
          selectedWorkspaceRoot={(harness.selectedThreadId ? harness.threadRoots[harness.selectedThreadId] : null) ?? harness.selectedWorkspaceRoot}
          codex={codex}
          claudeModels={harness.claudeModels}
          threadTitleGeneration={harness.threadTitleGeneration}
          recapGeneration={harness.recapGeneration}
          conversationStats={harness.conversationStats}
          conversationStatsData={{
            turns: harness.currentDetail?.turns ?? [],
            items: harness.currentDetail?.items ?? [],
            tokenUsage: harness.currentTokenUsage,
            costUsd: harness.currentCostUsd,
            creditUsage: threadCost.usage,
            costStatus: threadCost.status,
            costUpdatedAt: threadCost.updatedAt,
            thread: harness.currentThread,
            workspace,
            taskPlan: harness.currentTaskPlan,
          }}
          onTheme={harness.setTheme}
          onFontSize={harness.setFontSize}
          onResetFontSizes={harness.resetFontSizes}
          onSendShortcut={harness.setSendShortcut}
          onFollowUpMode={harness.setFollowUpMode}
          onActionShortcut={harness.setActionShortcut}
          onResetActionShortcuts={harness.resetActionShortcuts}
          onThreadTitleGeneration={harness.setThreadTitleGeneration}
          onRecapGeneration={harness.setRecapGeneration}
          onConversationStats={harness.setConversationStats}
          onOpenPlugins={() => { setSettingsOpen(false); setPluginsOpen(true) }}
          onClose={() => {
            setSettingsOpen(false)
            setComposerFocusRequest((current) => current + 1)
          }}
        /></Suspense>
      )}
      {pluginsOpen && (
        <Suspense fallback={<div className="dialog-loading">正在加载插件设置…</div>}><PluginSettingsDialog
          workspaces={harness.workspaces}
          threads={harness.threads}
          selectedThreadId={harness.selectedThreadId}
          models={codex.models}
          onOpenSettings={() => { setPluginsOpen(false); setSettingsOpen('appearance') }}
          onClose={() => {
            setPluginsOpen(false)
            setComposerFocusRequest((current) => current + 1)
          }}
        /></Suspense>
      )}
    </div>
  )
}

function resolveHarnessInstructionConfig(config: CodexConfig): HarnessInstructionConfig {
  const fallbackFilenames = (config.project_doc_fallback_filenames ?? [])
    .filter((name): name is string => typeof name === 'string' && name.length > 0)
  const maxBytes = Number.isSafeInteger(config.project_doc_max_bytes) && (config.project_doc_max_bytes ?? 0) > 0
    ? config.project_doc_max_bytes!
    : 32 * 1024
  return { fallbackFilenames, maxBytes }
}

function harnessInstructionConfigFor(config: HarnessInstructionConfig, provider: 'codex' | 'claude'): HarnessInstructionConfig {
  if (provider === 'codex') return config
  return { fallbackFilenames: ['CLAUDE.md', 'CLAUDE.local.md'], maxBytes: config.maxBytes }
}

function SidebarEdgeToggle({
  collapsed,
  sidebarWidth,
  onToggle,
}: {
  collapsed: boolean
  sidebarWidth: number
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      className="app-sidebar-toggle"
      style={{ left: collapsed ? 18 : sidebarWidth }}
      title={collapsed ? '展开侧边栏' : '收起侧边栏'}
      aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
      onClick={onToggle}
    >
      {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
    </button>
  )
}

function pluginTabKey(pluginId: string, contributionId: string): string {
  return `${pluginId}:${contributionId}`
}

function LaunchScreen({ label }: { label: string }) {
  return <div className="launch-screen"><span className="launch-orbit" /><span>{label}</span></div>
}

function EmptyState({ hasWorkspaces, onNewThread, onWorkspace }: { hasWorkspaces: boolean; onNewThread: () => void; onWorkspace: () => void }) {
  return (
    <div className="empty-state">
      <div className="empty-state-icon"><PanelLeftClose size={22} /></div>
      <h1>{hasWorkspaces ? '选择一个会话' : '添加第一个工作区'}</h1>
      <p>{hasWorkspaces ? '从左侧打开历史会话，或在选定的主工作区中开始新的会话。' : '导航仅显示 Git 主工作区；链接 worktree 不会成为可选工作区。'}</p>
      <button type="button" onClick={hasWorkspaces ? onNewThread : onWorkspace}>{hasWorkspaces ? '新建会话' : '添加 Git 工作区'}</button>
    </div>
  )
}
