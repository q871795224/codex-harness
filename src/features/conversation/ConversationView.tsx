import { isUserInputRequestMethod } from '../../core/domain/userInput'
import { NativePlan, NativeAgentEntry } from '../claude/NativeProgress'
import { claudePlansByTurn } from '../../core/claude/nativeProgress'
import { isPureRelayDispatch, isRelayDispatchTool, relayDispatchReceipt } from '../../core/domain/relayDispatch'
import { ImageGenerationItem, ImageViewItem, WebSearchItem } from './BrowsingActivity'
import { readHistoryTurn } from './historyItems'
import { skillReads, skillReadStatus } from './skillActivity'
import { SkillCatalogContext, useSkillCatalog } from './SkillCatalog'
import { ToolCallDetails } from './ItemDetails'
import { WorkspacePicker } from './WorkspacePicker'
import { inspectItem } from './itemInspection'
import { RelayReports, relayReports } from './RelayReports'
import { UserMessageContent } from './UserMessageContent'
import { PersistentUserInputCard, matchesQuestionNavigation } from './PersistentUserInputCard'
import type { QuestionNavigation } from '../../core/questions/types'
import { asyncUserInputAnswered, asyncUserInputRequest } from './asyncUserInput'
import { createContext, memo, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import {
  Archive,
  ArchiveRestore,
  ArrowDownToLine,
  ArrowLeft,
  Bot,
  Check,
  CircleAlert,
  CircleStop,
  ChevronDown,
  ChevronRight,
  Command,
  Cloud,
  Copy,
  Link2,
  FileCode2,
  GitBranch,
  GitFork,
  NotebookPen,
  Pencil,
  Pin,
  PinOff,
  ShieldAlert,
  Sparkles,
  Terminal,
  UserRound,
  Wrench,
} from 'lucide-react'
import type { ApprovalRequest, PendingSteer, SendShortcut, Thread, ThreadItemEntry, Turn, TurnPlanStep, Workspace } from '../../core/domain/codex'
import { itemText, threadTitle } from '../../core/domain/codex'
import { messageLocator, parseMessageLocator } from '../../core/domain/messageLocator'
import { formatDuration, truncate } from '../../core/domain/format'
import { displayCommand } from './commandDisplay'
import { groupTranscriptTurns, summarizeProcessRows, type TranscriptItem, type TranscriptTurn } from './transcript'
import { runtime } from '../../core/runtime/bridge'
import { writeClipboard, writeClipboardAfter } from '../markdown/clipboard'
import { JiraProvider } from '../markdown/JiraLink'
import { Markdown, MarkdownLocalFilesContext } from '../markdown/Markdown'
import { WorkingStatus } from './ConversationStats'
import { collectNativeAgentActivities, type NativeAgentActivity } from './agentActivity'

const ReferenceTitleContext = createContext('')
const MessageThreadContext = createContext<string | null>(null)

const StudyOpening = createContext<string | undefined>(undefined)

interface ConversationHeaderProps {
  study?: { title: string; onBack: () => void }
  environmentLabel?: string
  readOnly?: boolean
  renameDisabled?: boolean
  automaticWorkspace?: boolean
  thread: Thread
  workspace: Workspace | null
  gitContextResolved: boolean
  archived: boolean
  isWorking: boolean
  pinned: boolean
  workspaceChanging: boolean
  canChangeWorkspace: boolean
  /** 当前会话绑定的项目名；null 表示未绑定。 */
  projectName?: string | null
  /** 已绑定时点 chip 触发（跳项目 tab 并选中该项目）。 */
  onOpenProject?: () => void
  onRename: (name: string) => void
  onArchive: () => void
  onUnarchive: () => void
  onTogglePinned: () => void
  onChooseWorkspace: () => void
  onOpenThread?: (threadId: string) => void
  headerActions?: ReactNode
}

export function ConversationHeader({ study, environmentLabel, readOnly = false, renameDisabled = readOnly, automaticWorkspace = false, thread, workspace, gitContextResolved, archived, isWorking, pinned, workspaceChanging, canChangeWorkspace, projectName, onOpenProject, onRename, onArchive, onUnarchive, onTogglePinned, onChooseWorkspace, onOpenThread, headerActions }: ConversationHeaderProps) {
  const [editingTitle, setEditingTitle] = useState(false)
  const [title, setTitle] = useState(threadTitle(thread))

  const displayTitle = study ? thread.name?.trim() || study.title : threadTitle(thread)
  const saveTitle = () => {
    onRename(title)
    setEditingTitle(false)
  }

  return (
    <header className={study ? 'thread-header study-header' : 'thread-header'}>
      {study && <button type="button" className="study-return" onClick={study.onBack} title="返回学习" aria-label="返回学习"><ArrowLeft size={17} /></button>}
      <div className="thread-title-wrap">
        {editingTitle ? (
          <input
            autoFocus
            className="thread-title-editor"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onBlur={saveTitle}
            onKeyDown={(event) => {
              const action = titleEditorKeyAction(event.key, event.nativeEvent.isComposing, event.keyCode)
              if (action === 'cancel') {
                setTitle(displayTitle)
                setEditingTitle(false)
              }
              if (action === 'save') saveTitle()
            }}
          />
        ) : (
          <button
            className="thread-title-button"
            type="button"
            onClick={() => {
              setTitle(displayTitle)
              setEditingTitle(true)
            }}
            disabled={renameDisabled}
            title="重命名会话"
          >
            <h1>{displayTitle}</h1>
            <Pencil size={15} />
          </button>
        )}
        {!study && <div className="thread-context">
          {environmentLabel ? <span className="thread-environment" title={environmentLabel}><Cloud size={13} /><span>{environmentLabel}</span></span> : <>
          <span><GitBranch size={13} />{automaticWorkspace ? '自动选择工作区' : workspace?.name ?? '未分组'}</span>
          {!automaticWorkspace && <span>{threadGitContextLabel(thread.gitInfo, gitContextResolved)}</span>}
          </>}
          {thread.forkedFromId && (
            <button type="button" className="thread-origin" onClick={() => onOpenThread?.(thread.forkedFromId!)} title="打开分支来源会话">
              <GitFork size={12} />来自 {thread.forkedFromId.replace(/^claude:/, '').slice(0, 8)}
            </button>
          )}
          {!environmentLabel && <>
          <button
            type="button"
            className="thread-path"
            title={automaticWorkspace ? '发送后自动选择工作区，也可手动指定' : `${thread.cwd}\n点击切换 checkout 或 worktree`}
            disabled={!canChangeWorkspace || workspaceChanging}
            onClick={onChooseWorkspace}
          >
            {workspaceChanging ? '正在选择…' : automaticWorkspace ? '手动选择' : thread.cwd}
          </button>
          </>}
          {projectName && (
            <button
              type="button"
              className="thread-project"
              title="打开项目文档"
              onClick={() => onOpenProject?.()}
            >
              <NotebookPen size={12} />{projectName}
            </button>
          )}
          {headerActions && <span className="thread-header-actions">{headerActions}</span>}
        </div>}
      </div>
      {!study && <div className="thread-header-primary-actions">
        <button
          type="button"
          className={`header-action ${pinned ? 'pinned' : ''}`}
          onClick={onTogglePinned}
          title={pinned ? '取消置顶会话' : '置顶会话'}
          aria-pressed={pinned}
        >
          {pinned ? <PinOff size={16} /> : <Pin size={16} />}
          {pinned ? '取消置顶' : '置顶'}
        </button>
        <button
          type="button"
          className="header-action"
          disabled={readOnly || (!archived && isWorking)}
          onClick={archived ? onUnarchive : onArchive}
          title={archived ? '恢复会话' : '归档会话'}
        >
          {archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
          {archived ? '恢复' : '归档'}
        </button>
      </div>}
    </header>
  )
}

export function threadGitContextLabel(thread: Thread['gitInfo'], resolved: boolean): string {
  if (!resolved) return '-'
  if (thread?.branch) return thread.branch
  return thread?.sha?.slice(0, 7) ?? '-'
}

export function titleEditorKeyAction(key: string, isComposing: boolean, keyCode = 0): 'save' | 'cancel' | null {
  if (isComposing || keyCode === 229) return null
  if (key === 'Escape') return 'cancel'
  if (key === 'Enter') return 'save'
  return null
}

interface ConversationViewProps {
  studyLabel?: string
  threadId?: string
  referenceTitle?: string
  /** 路由会话不选工作区，子会话的目录由它派活时指定。 */
  relay?: boolean
  provider?: 'codex' | 'claude' | 'superbot'
  items: ThreadItemEntry[]
  turns: Turn[]
  cwd: string
  questionNavigation?: QuestionNavigation | null
  approvals: ApprovalRequest[]
  pendingSteers?: PendingSteer[]
  sendShortcut?: SendShortcut
  workspace: Workspace | null
  workspaces: Workspace[]
  workspaceChanging: boolean
  initialScrollTop: number | null
  scrollToLatestRequest: number
  hasOlderTurns: boolean
  loadingOlderTurns: boolean
  onAnswerApproval: (request: ApprovalRequest, decision: unknown) => void | Promise<void>
  onLoadOlderTurns: () => void
  onScrollPosition: (scrollTop: number) => void
  onWorkspaceChange: (workspaceRoot: string) => void
  onChooseWorkspace: () => void
  onForkTurn?: (turnId: string) => void
  forkingTurnId?: string | null
  onOpenThread?: (threadId: string) => void
  rawOverrides?: ReadonlySet<string>
  onRawOverrideToggle?: (messageKey: string) => void
  agentApprovalCounts?: Record<string, number>
  activeTurnIds?: Record<string, string>
  onInterruptAgent?: (threadId: string) => void
  newThreadHeader?: ReactNode
  newThreadPanels?: ReactNode
  automaticWorkspace?: boolean
  recap?: { text: string; createdAt: number } | null
  rawMode: boolean
  working: boolean
  backgroundWorking?: boolean
  workingTurnId: string | null
  workingStartedAt: number | null
  onRawModeToggle: () => void
  onContinueAfterFailure?: () => void
  continueDisabled?: boolean
  /**
   * Esc 循环：递增此值让 conversation-scroll 容器获得焦点（vim 导航入口）。
   */
  conversationFocusRequest?: number
  /**
   * 追加渲染在 agent 最终回答操作行（copy/raw/fork）右侧的扩展操作（右对齐）。
   * 用于插件挂载「归档到项目」之类的 turn 级入口；返回 null 则不渲染。
   */
  banners?: ReactNode
  renderTurnActions?: (turnId: string) => ReactNode
}

export function ConversationView({ studyLabel, threadId, referenceTitle, relay = false, provider = 'codex', items, turns, cwd, approvals, questionNavigation, pendingSteers = [], sendShortcut = 'mod-enter', workspace, workspaces, workspaceChanging, initialScrollTop, scrollToLatestRequest, hasOlderTurns, loadingOlderTurns, onAnswerApproval, onLoadOlderTurns, onScrollPosition, onWorkspaceChange, onChooseWorkspace, onForkTurn, forkingTurnId = null, onOpenThread, rawOverrides, onRawOverrideToggle, agentApprovalCounts = {}, activeTurnIds = {}, onInterruptAgent, newThreadHeader, newThreadPanels, automaticWorkspace = false, recap, rawMode, working, backgroundWorking = false, workingTurnId, workingStartedAt, onRawModeToggle, onContinueAfterFailure, continueDisabled = false, conversationFocusRequest = 0, renderTurnActions, banners }: ConversationViewProps) {
  const skillCatalog = useSkillCatalog(cwd, provider === 'codex' && items.some(({ item }) => skillReads(item).length > 0))
  const scrollRef = useRef<HTMLDivElement>(null)
  const initiallyPositioned = useRef(false)
  const followingLatest = useRef(initialScrollTop === null)
  const handledScrollRequest = useRef(scrollToLatestRequest)
  const observedContentHeight = useRef(0)
  const lastVimKey = useRef('')

  useEffect(() => {
    if (conversationFocusRequest > 0) scrollRef.current?.focus()
  }, [conversationFocusRequest])

  const handleVimKeyDown = (event: ReactKeyboardEvent) => {
    if (event.target !== scrollRef.current) return
    const scroll = scrollRef.current
    if (!scroll) return
    const lineHeight = 24
    switch (event.key) {
      case 'j':
        scroll.scrollTop += lineHeight
        event.preventDefault()
        lastVimKey.current = ''
        return
      case 'k':
        scroll.scrollTop -= lineHeight
        event.preventDefault()
        lastVimKey.current = ''
        return
      case 'g':
        if (lastVimKey.current === 'g') {
          scroll.scrollTop = 0
          event.preventDefault()
          lastVimKey.current = ''
          return
        }
        break
      case 'G':
        scroll.scrollTop = scroll.scrollHeight
        event.preventDefault()
        lastVimKey.current = ''
        return
      default:
        lastVimKey.current = ''
        return
    }
    lastVimKey.current = event.key
  }

  useLayoutEffect(() => {
    const scroll = scrollRef.current
    if (!scroll || initiallyPositioned.current) return
    scroll.scrollTop = initialScrollTop ?? scroll.scrollHeight
    followingLatest.current = initialScrollTop === null || isNearConversationBottom(scroll)
    initiallyPositioned.current = true
  }, [initialScrollTop, items.length])

  useLayoutEffect(() => {
    const scroll = scrollRef.current
    if (!scroll || handledScrollRequest.current === scrollToLatestRequest) return
    handledScrollRequest.current = scrollToLatestRequest
    followingLatest.current = true
    scroll.scrollTop = scroll.scrollHeight
  }, [scrollToLatestRequest])

  useLayoutEffect(() => {
    const scroll = scrollRef.current
    if (!scroll || !initiallyPositioned.current) return
    if (followingLatest.current && observedContentHeight.current !== scroll.scrollHeight) {
      scroll.scrollTop = scroll.scrollHeight
    }
    observedContentHeight.current = scroll.scrollHeight
  })

  const scrollToBottom = () => {
    followingLatest.current = true
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }
  const asyncRequests = provider === 'codex' && threadId ? items.flatMap((entry, index) => {
    const request = asyncUserInputRequest(threadId, entry.item, entry.turnId)
    return request ? [{ request, turnId: entry.turnId, answered: asyncUserInputAnswered(request, items.slice(index + 1), pendingSteers.map((steer) => steer.text)) }] : []
  }) : []
  const asyncById = new Map(asyncRequests.map(({ request, answered }) => [request.id, answered]))
  const transcriptItems = items.flatMap((entry) => {
    const answered = asyncById.get(entry.item.id ?? '')
    if (answered === undefined) return [entry]
    // Keep answered questions at their original position as process history.
    return answered ? [{ ...entry, item: { ...entry.item, phase: 'commentary' as const } }] : []
  })
  const rawTranscriptRows = transcriptItems.map((entry) => ({ entry, agentText: undefined, showAgentLabel: true }))
  const agentLabel = studyLabel ?? (provider === 'superbot' ? 'Superbot' : provider === 'claude' ? 'Claude' : 'Codex')
  const turnDetails = turns.map((turn) => ({ id: turn.id, status: turn.status, error: turn.error, itemsView: turn.itemsView }))
  const activeTurnIndex = turnDetails.findIndex((turn) => turn.id === workingTurnId)
  if (workingTurnId && activeTurnIndex >= 0) turnDetails[activeTurnIndex] = { ...turnDetails[activeTurnIndex], status: 'inProgress' }
  else if (workingTurnId) turnDetails.push({ id: workingTurnId, status: 'inProgress', error: null, itemsView: undefined })
  const transcriptTurns = rawMode ? [] : groupTranscriptTurns(transcriptItems, turnDetails)
  const nativePlans = provider === 'claude' ? claudePlansByTurn(transcriptItems) : null
  const latestTurnId = turns.at(-1)?.id ?? null
  const workingMessageIndex = rawMode && working ? latestAgentMessageIndex(rawTranscriptRows, workingTurnId) : -1
  const activeTurnHasContent = transcriptTurns.some((turn) => turn.turnId === workingTurnId && (turn.processRows.length > 0 || turn.finalRows.length > 0))
  const agentActivities = collectNativeAgentActivities(items, agentApprovalCounts)

  return (
    <JiraProvider threadId={threadId} working={working}>
    <MarkdownLocalFilesContext.Provider value={provider !== 'superbot'}>
    <SkillCatalogContext.Provider value={skillCatalog}>
    <ReferenceTitleContext.Provider value={referenceTitle ?? ''}>
    <MessageThreadContext.Provider value={threadId ?? null}>
    <StudyOpening.Provider value={studyLabel && !hasOlderTurns ? items.find(e => e.item.type === 'userMessage')?.item.id : undefined}>
    <section className="conversation-pane" aria-label="对话内容">
      {working && <div className="conversation-working-line" aria-hidden><span /></div>}
      <div className="conversation-scroll" ref={scrollRef} tabIndex={0} onKeyDown={handleVimKeyDown} onScroll={(event) => {
        followingLatest.current = isNearConversationBottom(event.currentTarget)
        onScrollPosition(event.currentTarget.scrollTop)
      }}>
        <div className="message-column">
          {rawMode && (
            <div className="raw-mode-banner" role="status">
              <Terminal size={13} />
              <span><strong>RAW</strong> 原始 Markdown 文本</span>
              <button type="button" onClick={onRawModeToggle}>退出</button>
            </div>
          )}
          {hasOlderTurns && (
            <button className="load-older-turns" type="button" onClick={onLoadOlderTurns} disabled={loadingOlderTurns}>
              {loadingOlderTurns ? '正在加载更早消息…' : '加载更早消息'}
            </button>
          )}
          {agentActivities.length > 0 && (
            <AgentActivitySummary
              activities={agentActivities}
              activeTurnIds={activeTurnIds}
              onOpenThread={onOpenThread}
              onInterrupt={onInterruptAgent}
            />
          )}
          {items.length === 0 && !studyLabel && (
            <div className="fresh-thread-wrap">
              <div className="fresh-thread-row">
                <div className="fresh-thread">
                  <div className="fresh-thread-mark"><Bot size={18} /></div>
                  <p>
                    {relay ? '这是路由会话：把要做的事交给它，它会开子会话去完成，子会话做完后自动汇报回来。' : provider === 'superbot' ? '在公司云端开启一段新的 Superbot 会话吧。' : <>
                    在
                    <WorkspacePicker
                      value={automaticWorkspace ? '' : workspace?.root ?? ''}
                      workspaces={workspaces}
                      allowAutomatic
                      disabled={workspaceChanging}
                      onChange={onWorkspaceChange}
                      onChooseDirectory={onChooseWorkspace}
                    />
                    开启一段新的 {provider === 'claude' ? 'Claude' : 'Codex'} 会话吧。</>}

                  </p>
                </div>
                {newThreadHeader && <div className="fresh-thread-header">{newThreadHeader}</div>}
              </div>
              {newThreadPanels}
            </div>
          )}
          {rawMode ? rawTranscriptRows.map((row, index) => (
            <ThreadItemView
              key={transcriptRowKey(row, index)}
              entry={row.entry}
              agentText={row.agentText}
              showAgentLabel={row.showAgentLabel}
              rawMode
              rawOverrides={rawOverrides}
              onRawOverrideToggle={onRawOverrideToggle}
              cwd={cwd}
              agentLabel={agentLabel}
              onOpenThread={onOpenThread}
              workingStartedAt={index === workingMessageIndex ? workingStartedAt : undefined}
            />
          )) : transcriptTurns.map((turn) => (
            <TranscriptTurnView
              key={turn.turnId}
              turn={turn}
              relay={relay}
              nativePlan={nativePlans?.get(turn.turnId)}
              historyThreadId={provider === 'codex' ? threadId : undefined}
              agentLabel={agentLabel}
              working={working && turn.turnId === workingTurnId}
              workingStartedAt={workingStartedAt}
              canContinue={Boolean(onContinueAfterFailure) && !working && !continueDisabled && latestTurnId === turn.turnId}
              onContinue={onContinueAfterFailure}
              cwd={cwd}
              onOpenThread={onOpenThread}
              onFork={onForkTurn}
              forking={forkingTurnId === turn.turnId}
              rawOverrides={rawOverrides}
              onRawOverrideToggle={onRawOverrideToggle}
              renderTurnActions={renderTurnActions}
            />
          ))}
          {rawMode && provider === 'codex' && threadId && turns.filter((turn) => turn.itemsView === 'summary').map((turn) => (
            <ProcessGroup
              key={`raw-history:${turn.id}`}
              rows={[]}
              loadHistory={async (signal) => processHistoryRows(await readHistoryTurn(threadId, turn.id, signal), turn.status)
                .filter((row) => !items.some((entry) => entry.turnId === turn.id && entry.item.id === row.entry.item.id))}
              agentLabel={agentLabel}
              status={turn.status}
              hasFinalAnswer={false}
              working={working && turn.id === workingTurnId}
              workingStartedAt={workingStartedAt}
              cwd={cwd}
              onOpenThread={onOpenThread}
            />
          ))}
          {rawMode && turns.filter((turn) => turn.status === 'failed').map((turn) => (
            <TurnFailureNotice
              key={`failure:${turn.id}`}
              error={turn.error}
              agentLabel={agentLabel}
              canContinue={Boolean(onContinueAfterFailure) && !working && !continueDisabled && latestTurnId === turn.id}
              onContinue={onContinueAfterFailure}
            />
          ))}
          {working && (rawMode ? workingMessageIndex < 0 : !activeTurnHasContent) && (
            <article className="message agent-message working-message">
              <div className="message-label"><Bot size={15} />{agentLabel}</div>
              <WorkingStatus key={workingTurnId} startedAt={workingStartedAt} background={backgroundWorking} />
            </article>
          )}
          {banners}
          {recap && (
            <div className="recap-banner" role="status">
              <Sparkles size={14} aria-hidden />
              <div className="recap-banner-body">
                <strong>会话回顾</strong>
                <p>{recap.text}</p>
              </div>
            </div>
          )}
          {questionNavigation && questionNavigation.locator.thread === threadId
            && !approvals.some(request => matchesQuestionNavigation(request, questionNavigation))
            && !asyncRequests.some(({ request, answered, turnId }) => !answered && working && turnId === workingTurnId
              && !turns.some(turn => turn.id === turnId && turn.status !== 'inProgress') && matchesQuestionNavigation(request, questionNavigation))
            && <p role="status">当前没有这个待回答的问题，请查看会话中的实际状态。</p>}
          {approvals.map((request) => (
            isUserInputRequestMethod(request.method)
              ? <PersistentUserInputCard key={String(request.id)} request={request} navigation={questionNavigation} sendShortcut={sendShortcut} onAnswer={onAnswerApproval} />
              : <ApprovalCard key={String(request.id)} request={request} onAnswer={onAnswerApproval} />
          ))}
          {asyncRequests.filter(({ turnId }) => turnId === workingTurnId && working
            && !turns.some((turn) => turn.id === turnId && turn.status !== 'inProgress')).map(({ request, answered }) => (
            <AsyncUserInputCard navigation={questionNavigation} key={`${request.threadId}:${request.id}`} request={request} answered={answered} sendShortcut={sendShortcut} onAnswer={onAnswerApproval} />
          ))}
        </div>
      </div>
      <button type="button" className="scroll-to-bottom" onClick={scrollToBottom} title="回到对话底部" aria-label="回到对话底部">
        <ArrowDownToLine size={17} />
      </button>
    </section>
    </StudyOpening.Provider>
    </MessageThreadContext.Provider>
    </ReferenceTitleContext.Provider>
    </SkillCatalogContext.Provider>
    </MarkdownLocalFilesContext.Provider>
    </JiraProvider>
  )
}

function AsyncUserInputCard({ request, answered, sendShortcut, onAnswer, navigation }: {
  navigation?: QuestionNavigation | null
  request: ApprovalRequest
  answered: boolean
  sendShortcut: SendShortcut
  onAnswer: (request: ApprovalRequest, decision: unknown) => void | Promise<void>
}) {
  const [submitted, setSubmitted] = useState(false)
  if (answered || submitted) return null
  return <PersistentUserInputCard request={request} navigation={navigation} sendShortcut={sendShortcut} onAnswer={async (request, response) => {
    await onAnswer(request, response)
    setSubmitted(true)
  }} />
}

function AgentActivitySummary({ activities, activeTurnIds, onOpenThread, onInterrupt }: {
  activities: NativeAgentActivity[]
  activeTurnIds: Record<string, string>
  onOpenThread?: (threadId: string) => void
  onInterrupt?: (threadId: string) => void
}) {
  const activeCount = activities.filter((activity) => activeTurnIds[activity.threadId] || isAgentActive(activity.status)).length
  return (
    <section className="agent-activity-summary" aria-label="Agent Activity">
      <header><span><GitFork size={14} />Agent Activity</span><small>{activeCount > 0 ? `${activeCount} 个运行中` : `${activities.length} 个 Agent`}</small></header>
      <div>
        {activities.map((activity) => (
          <article key={activity.threadId}>
            <button type="button" className="agent-activity-open" onClick={() => onOpenThread?.(activity.threadId)} disabled={!onOpenThread} title="打开子 Agent 会话">
              <strong>{activity.task ? truncate(activity.task, 72) : activity.agentPath || collabToolLabel(activity.tool)}</strong>
              <span>{activityStatusLabel(activity.status)}</span>
              {activity.approvalCount > 0 && <em>{activity.approvalCount} 个审批</em>}
              {activity.message && <small>{truncate(activity.message, 90)}</small>}
            </button>
            {activeTurnIds[activity.threadId] && onInterrupt && (
              <button type="button" className="agent-activity-stop" onClick={() => onInterrupt(activity.threadId)} title="停止子 Agent 当前轮">
                <CircleStop size={13} />停止
              </button>
            )}
          </article>
        ))}
      </div>
    </section>
  )
}

function isAgentActive(status: string): boolean {
  return status === 'pendingInit' || status === 'running' || status === 'inProgress'
}

function transcriptRowKey(row: TranscriptItem, index: number): string {
  return `${row.entry.turnId}:${row.entry.item.id ?? index}`
}

// Stable per-message key used for the per-message raw override. Only text
// messages (user / agent) get a raw toggle; for those the item id is reliable.
export function messageRawKey(entry: ThreadItemEntry): string | null {
  const id = entry.item.id
  if (!id) return null
  return `${entry.turnId}:${id}`
}

export function isNearConversationBottom(scroll: Pick<HTMLElement, 'scrollTop' | 'clientHeight' | 'scrollHeight'>): boolean {
  return scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 48
}

export function latestAgentMessageIndex(rows: Array<{ entry: ThreadItemEntry }>, turnId: string | null): number {
  if (!turnId) return -1
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]
    if (row.entry.turnId === turnId && row.entry.item.type === 'agentMessage') return index
  }
  return -1
}

function TranscriptTurnView({ turn, nativePlan, relay, historyThreadId, agentLabel, working, workingStartedAt, canContinue, onContinue, cwd, onOpenThread, onFork, forking, rawOverrides, onRawOverrideToggle, renderTurnActions }: {
  turn: TranscriptTurn
  nativePlan?: TurnPlanStep[]
  relay: boolean
  historyThreadId?: string
  agentLabel: string
  working: boolean
  workingStartedAt: number | null
  canContinue: boolean
  onContinue?: () => void
  cwd: string
  onOpenThread?: (threadId: string) => void
  onFork?: (turnId: string) => void
  forking: boolean
  rawOverrides?: ReadonlySet<string>
  onRawOverrideToggle?: (messageKey: string) => void
  renderTurnActions?: (turnId: string) => ReactNode
}) {
  const renderableRows = turn.processRows.filter(isRenderableProcessRow)
  const dispatchCalls = relay ? renderableRows.filter(({ entry }) => isRelayDispatchTool(entry.item.tool)) : []
  const dispatchWarnings = dispatchCalls.flatMap(({ entry }) => {
    const receipt = relayDispatchReceipt(entry.item)
    return receipt?.warning ? [{ turnId: receipt.turnId, warning: receipt.warning }] : []
  })
  const onlyConfirmation = turn.status !== 'failed' && turn.status !== 'interrupted'
    && isPureRelayDispatch(dispatchCalls.map(row => row.entry.item), copyableTranscriptText(turn.finalRows))
  const processRows = onlyConfirmation ? renderableRows.filter(row => !dispatchCalls.includes(row)) : renderableRows
  const hasFinalAnswer = turn.finalRows.length > 0 && !onlyConfirmation
  const loadHistory = historyThreadId && turn.itemsView === 'summary'
    ? async (signal: AbortSignal) => processHistoryRows(await readHistoryTurn(historyThreadId, turn.turnId, signal), turn.status)
    : undefined
  const finalRawKey = turn.finalRows.length > 0 ? messageRawKey(turn.finalRows[0].entry) : null
  const finalRawActive = finalRawKey !== null && (rawOverrides?.has(finalRawKey) ?? false)
  return (
    <section className={`conversation-turn${working ? ' running' : ''}`} data-turn-id={turn.turnId}>
      {turn.userRows.map((row, index) => {
        if (relay && row.entry.item.type === 'userMessage') {
          const reports = relayReports(itemText(row.entry.item))
          if (reports) return <RelayReports key={transcriptRowKey(row, index)} reports={reports} />
        }
        return <ThreadItemView key={transcriptRowKey(row, index)} entry={row.entry} rawMode={false}
          rawOverrides={rawOverrides} onRawOverrideToggle={onRawOverrideToggle}
          cwd={cwd} agentLabel={agentLabel} onOpenThread={onOpenThread} />
      })}
      {dispatchWarnings.map(({ turnId, warning }) => <p key={turnId} role="alert">{warning}</p>)}
      {(processRows.length > 0 || hasFinalAnswer || loadHistory) && (
        <div className="assistant-turn">
          {nativePlan && <NativePlan steps={nativePlan} />}
          {(processRows.length > 0 || loadHistory) && (
            <ProcessGroup
              rows={processRows}
              loadHistory={loadHistory}
              agentLabel={agentLabel}
              status={turn.status}
              hasFinalAnswer={turn.finalRows.length > 0}
              working={working}
              workingStartedAt={workingStartedAt}
              cwd={cwd}
              onOpenThread={onOpenThread}
            />
          )}
          {hasFinalAnswer && (
            <section className="final-answer" aria-label={`${agentLabel} 最终回答`}>
              <div className="final-answer-heading">
                <span><Bot size={15} />{agentLabel}</span>
                <small>最终回答</small>
              </div>
              {turn.finalRows.map((row, index) => (
                <ThreadItemView
                  key={transcriptRowKey(row, index)}
                  entry={row.entry}
                  agentText={row.agentText}
                  showAgentLabel={false}
                  hideMessageActions
                  rawMode={false}
                  rawOverrides={rawOverrides}
                  onRawOverrideToggle={onRawOverrideToggle}
                  cwd={cwd}
                  agentLabel={agentLabel}
                  onOpenThread={onOpenThread}
                />
              ))}
              {working && <WorkingStatus key={turn.turnId} startedAt={workingStartedAt} />}
              {!working && turn.status !== 'inProgress' && (
                <MessageActions
                  entry={turn.finalRows[0].entry}
                  copyText={copyableTranscriptText(turn.finalRows)}
                  onFork={onFork ? () => onFork(turn.turnId) : undefined}
                  forking={forking}
                  rawActive={finalRawActive}
                  onToggleRaw={finalRawKey !== null && onRawOverrideToggle ? () => onRawOverrideToggle(finalRawKey) : undefined}
                  trailingActions={renderTurnActions?.(turn.turnId) ?? undefined}
                />
              )}
            </section>
          )}
        </div>
      )}
      {turn.status === 'failed' && <TurnFailureNotice error={turn.error} agentLabel={agentLabel} canContinue={canContinue} onContinue={onContinue} />}
    </section>
  )
}

function TurnFailureNotice({ error, agentLabel = 'Codex', canContinue, onContinue }: {
  error: Turn['error'] | undefined
  agentLabel?: string
  canContinue: boolean
  onContinue?: () => void
}) {
  const reason = error?.message?.trim() || `${agentLabel} 未返回更具体的失败原因。`
  return (
    <article className="turn-failure-notice" role="alert">
      <div className="turn-failure-copy">
        <span><CircleAlert size={15} />执行失败</span>
        <p>{reason}</p>
      </div>
      {canContinue && onContinue && (
        <button type="button" onClick={onContinue} title="在当前会话中新开一轮并发送“继续”；不会重试上一条请求。">继续</button>
      )}
    </article>
  )
}

function processHistoryRows(items: ThreadItemEntry[], status: Turn['status'] | undefined): TranscriptItem[] {
  const turnId = items[0]?.turnId
  if (!turnId) return []
  return (groupTranscriptTurns(items, [{ id: turnId, status: status ?? 'completed', error: null }])[0]?.processRows ?? []).filter(isRenderableProcessRow)
}

function mergeProcessRows(history: TranscriptItem[], live: TranscriptItem[]): TranscriptItem[] {
  const rows = new Map(history.map((row, index) => [transcriptRowKey(row, index), row]))
  for (const [index, row] of live.entries()) rows.set(transcriptRowKey(row, index), row)
  return [...rows.values()]
}

function ProcessGroup({ rows: liveRows, loadHistory, agentLabel, status, hasFinalAnswer, working, workingStartedAt, cwd, onOpenThread }: {
  rows: TranscriptItem[]
  loadHistory?: (signal: AbortSignal) => Promise<TranscriptItem[]>
  agentLabel: string
  status: Turn['status'] | undefined
  hasFinalAnswer: boolean
  working: boolean
  workingStartedAt: number | null
  cwd: string
  onOpenThread?: (threadId: string) => void
}) {
  const skillCatalog = useContext(SkillCatalogContext)
  const keepOpen = !loadHistory && (working || !hasFinalAnswer || status === 'failed' || status === 'interrupted')
  const [open, setOpen] = useState(keepOpen)
  const [historyRows, setHistoryRows] = useState<TranscriptItem[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => { controller.current?.abort(); controller.current = null }, [])
  const rows = historyRows ? mergeProcessRows(historyRows, liveRows) : liveRows
  const load = async () => {
    if (!loadHistory || controller.current) return
    const request = new AbortController()
    controller.current = request
    setLoading(true); setError(null)
    try {
      const result = await loadHistory(request.signal)
      if (!request.signal.aborted) setHistoryRows(result)
    } catch (error) {
      if (!request.signal.aborted) setError(error instanceof Error ? error.message : String(error))
    } finally {
      if (controller.current === request) {
        controller.current = null
        setLoading(false)
      }
    }
  }
  const toggle = () => {
    setOpen(!open)
    if (open) {
      controller.current?.abort()
      controller.current = null
      setLoading(false)
    } else if (historyRows === null) void load()
  }

  useEffect(() => {
    if (keepOpen) setOpen(true)
    else setOpen(false)
  }, [keepOpen])

  const waitingForChildren = working && rows.some(({ entry: { item } }) =>
    item.type === 'dynamicToolCall' && item.status === 'inProgress'
      && (item.tool === 'harness_session_wait' || item.tool === 'mcp__harness__harness_session_wait'))
  const state = working ? 'running' : status === 'failed' ? 'failed' : status === 'interrupted' ? 'interrupted' : 'completed'
  return (
    <section className={`process-group ${state}`}>
      <button type="button" className="process-group-toggle" aria-expanded={open} onClick={toggle}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span className="process-group-title">{waitingForChildren ? '等待子会话汇报' : working ? `${agentLabel} 正在执行` : status === 'failed' ? '执行失败' : status === 'interrupted' ? '执行已中断' : '执行过程'}</span>
        <span className="process-group-summary">{loadHistory && historyRows === null ? '展开后加载历史过程' : summarizeProcessRows(rows, skillCatalog)}</span>
        {state !== 'completed' && <small>{state === 'running' ? '运行中' : state === 'failed' ? '失败' : '已中断'}</small>}
      </button>
      {open && (
        <div className="process-group-body">
          {loading && <p role="status">正在加载执行过程…</p>}
          {error && <div role="alert">{error}<button type="button" onClick={() => void load()}>重试加载过程</button></div>}
          {historyRows?.length === 0 && rows.length === 0 && <p>本轮没有可展示的执行过程。</p>}
          {rows.map((row, index) => (
            <ThreadItemView
              key={transcriptRowKey(row, index)}
              entry={row.entry}
              agentText={row.agentText}
              showAgentLabel={false}
              rawMode={false}
              cwd={cwd}
              agentLabel={agentLabel}
              onOpenThread={onOpenThread}
            />
          ))}
          {working && <WorkingStatus key={rows[0]?.entry.turnId} startedAt={workingStartedAt} />}
        </div>
      )}
    </section>
  )
}

function isRenderableProcessRow(row: TranscriptItem): boolean {
  return !['reasoning', 'rawResponse', 'internal'].includes(row.entry.item.type)
}

const ThreadItemView = memo(function ThreadItemView({
  entry,
  agentText,
  showAgentLabel = true,
  hideMessageActions = false,
  agentLabel = 'Codex',
  rawMode,
  rawOverrides,
  onRawOverrideToggle,
  workingStartedAt,
  cwd,
  onOpenThread,
}: {
  entry: ThreadItemEntry
  agentText?: string
  showAgentLabel?: boolean
  hideMessageActions?: boolean
  agentLabel?: string
  rawMode: boolean
  rawOverrides?: ReadonlySet<string>
  onRawOverrideToggle?: (messageKey: string) => void
  workingStartedAt?: number | null
  cwd: string
  onOpenThread?: (threadId: string) => void
}) {
  const { item } = entry
  const studyOpening = useContext(StudyOpening)
  const rawKey = messageRawKey(entry)
  const rawActive = rawKey !== null && (rawOverrides?.has(rawKey) ?? false)
  // Global /raw and the per-message toggle are independent: either one turns
  // this message raw. Last writer wins is per-message because each toggle only
  // ever flips its own key.
  const effectiveRaw = rawMode || rawActive
  const rawToggle = rawKey !== null && onRawOverrideToggle
    ? () => onRawOverrideToggle(rawKey)
    : undefined
  if (item.type === 'userMessage') {
    const text = itemText(item)
    const attachments = (item.content ?? []).filter((content) => content.type === 'localImage' || content.type === 'image' || content.type === 'mention')
    if (studyOpening && studyOpening === item.id && !effectiveRaw && !attachments.length && !item.remoteAttachments?.length && /^你的角色是[^\n]+。\n/.test(text)) {
      return (
        <details className="study-opening">
          <summary>查看开场说明</summary>
          <div className="user-bubble"><UserMessageContent item={item} text={text} cwd={cwd ?? null} raw={effectiveRaw} /></div>
          <MessageActions entry={entry} copyText={text} rawActive={rawActive} onToggleRaw={rawToggle} />
        </details>
      )
    }
    return text || attachments.length || item.remoteAttachments?.length ? (
      <article className="message user-message">
        <div className="message-label"><UserRound size={14} />你</div>
        <div className="user-bubble">
          <UserMessageContent item={item} text={text} cwd={cwd ?? null} raw={effectiveRaw} />
        </div>
        <MessageActions entry={entry} copyText={text} rawActive={rawActive} onToggleRaw={rawToggle} />
      </article>
    ) : null
  }
  if (item.type === 'agentMessage') {
    return (
      <article className="message agent-message">
        {showAgentLabel && <div className="message-label"><Bot size={15} />{agentLabel}</div>}
        <MessageBody jira text={agentText ?? item.text ?? ''} raw={effectiveRaw} cwd={cwd} />
        {!hideMessageActions && <MessageActions entry={entry} />}
        {workingStartedAt !== undefined && <WorkingStatus key={entry.turnId} startedAt={workingStartedAt} />}
      </article>
    )
  }
  if (item.type === 'plan') {
    return (
      <article className="message plan-message">
        <div className="message-label"><Command size={14} />计划</div>
        <MessageBody text={item.text ?? ''} raw={rawMode} cwd={cwd} />
      </article>
    )
  }
  if (item.type === 'webSearch') return <WebSearchItem item={item} />
  if (item.type === 'imageGeneration') return <ImageGenerationItem item={item} cwd={cwd} />
  if (item.type === 'imageView') return <ImageViewItem item={item} cwd={cwd} />
  if (item.type === 'commandExecution') return <CommandItem item={item} />
  if (item.type === 'fileChange') return <FileChangeItem item={item} cwd={cwd} />
  if ((item.tool === 'Agent' || item.tool === 'Task') && item.claudeInput) return <NativeAgentEntry item={item} />
  if (['mcpToolCall', 'dynamicToolCall', 'functionCallOutput'].includes(item.type)) return <McpItem item={item} />
  if (item.type === 'collabAgentToolCall') return <CollabAgentItem item={item} onOpenThread={onOpenThread} />
  if (['reasoning', 'rawResponse', 'internal'].includes(item.type)) return null
  return <GenericActivityItem item={item} />
})

function MessageActions({ entry, copyText, onFork, forking = false, rawActive = false, onToggleRaw, trailingActions }: {
  entry?: ThreadItemEntry
  copyText?: string
  onFork?: () => void
  forking?: boolean
  rawActive?: boolean
  onToggleRaw?: () => void
  /** 追加在 copy/raw/fork 之后、右对齐的扩展操作（如「归档到项目」）。 */
  trailingActions?: ReactNode
}) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [referenceState, setReferenceState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const threadId = useContext(MessageThreadContext)
  const title = useContext(ReferenceTitleContext)
  const reference = entry ? messageLocator(threadId, entry) : undefined
  const canCopy = Boolean(copyText?.trim())
  if (!canCopy && !reference && !onFork && !onToggleRaw && !trailingActions) return null

  const copyReference = async () => {
    if (!reference) return
    try {
      if (threadId?.startsWith('superbot:') && entry) {
        await writeClipboardAfter(reference, runtime.saveSuperbotReference(parseMessageLocator(reference), {
          name: title, role: entry.item.type === 'userMessage' ? 'user' : 'assistant', text: itemText(entry.item),
        }))
      } else {
        await writeClipboard(reference)
      }
      setReferenceState('copied')
    } catch {
      setReferenceState('failed')
    }
    window.setTimeout(() => setReferenceState('idle'), 1_500)
  }

  const copy = async () => {
    if (!copyText) return
    try {
      await writeClipboard(copyText)
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
    window.setTimeout(() => setCopyState('idle'), 1_500)
  }

  return (
    <div className="message-actions">
      {canCopy && (
        <button type="button" className={copyState} onClick={() => void copy()} aria-label="复制消息" data-tip="copy">
          {copyState === 'copied' ? <Check size={13} /> : <Copy size={13} />}
        </button>
      )}
      {reference && (
        <button type="button" className={referenceState} onClick={() => void copyReference()} aria-label="复制消息引用" data-tip={referenceState === 'copied' ? '已复制消息引用' : referenceState === 'failed' ? '复制失败，请重试' : threadId?.startsWith('superbot:') ? '复制消息引用并在本机保存这条消息' : '复制消息引用'}>
          {referenceState === 'copied' ? <Check size={13} /> : <Link2 size={13} />}
        </button>
      )}
      {onToggleRaw && (
        <button type="button" className={rawActive ? 'active' : undefined} onClick={onToggleRaw} aria-label={rawActive ? '恢复富文本渲染' : '以原始文本显示此消息'} aria-pressed={rawActive} data-tip="raw">
          <FileCode2 size={13} />
        </button>
      )}
      {onFork && (
        <button type="button" onClick={onFork} disabled={forking} aria-label="从此处开始分叉" data-tip="fork">
          <GitFork size={13} />
        </button>
      )}
      {trailingActions && <span className="message-actions-trailing">{trailingActions}</span>}
    </div>
  )
}

export function copyableTranscriptText(rows: TranscriptItem[]): string {
  return rows
    .map((row) => row.agentText ?? row.entry.item.text ?? '')
    .filter((text) => text.trim().length > 0)
    .join('\n\n')
}

function GenericActivityItem({ item }: { item: ThreadItemEntry['item'] }) {
  const labels: Record<string, string> = {
    webSearch: '网页搜索',
    dynamicToolCall: '工具调用',
    collabAgentToolCall: '协作 Agent',
    subAgentActivity: '子 Agent 活动',
    imageGeneration: '图片生成',
    imageView: '查看图片',
    contextCompaction: '整理上下文',
    enteredReviewMode: '进入代码审查',
    exitedReviewMode: '完成代码审查',
  }
  return (
    <article className="tool-card activity-card">
      <div className="tool-card-head static-head">
        <Wrench size={14} />
        <span>{labels[item.type] ?? `活动：${item.type}`}</span>
        <span>{item.status ?? ''}</span>
      </div>
    </article>
  )
}

function MessageBody({ text, raw, cwd, jira }: { jira?: boolean; text: string; raw: boolean; cwd: string }) {
  if (raw) return <pre className="raw-response">{text}</pre>
  return (
    <div className="markdown-body">
      <Markdown text={text} cwd={cwd} collapsibleJson jira={jira} />
    </div>
  )
}

function CommandItem({ item }: { item: ThreadItemEntry['item'] }) {
  const skillCatalog = useContext(SkillCatalogContext)
  const reads = skillReads(item, skillCatalog)
  const skillLabel = reads.map((read) => read.name).join('、')
  const [open, setOpen] = useState(false)
  const rawCommand = String(item.command ?? '命令')
  const command = displayCommand(rawCommand)
  return (
    <article className={`tool-card command-card ${item.status === 'failed' ? 'failed' : ''}`}>
      <button type="button" className="tool-card-head" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        {reads.length > 0 ? <Sparkles size={15} /> : <Terminal size={15} />}
        <code title={reads.length > 0 ? reads.map((read) => read.path).join('\n') : rawCommand}>{reads.length > 0 ? `读取技能：${skillLabel}` : truncate(command, 110)}</code>
        <span>{reads.length > 0 ? skillReadStatus(item) : item.status === 'inProgress' ? '运行中' : item.exitCode === 0 ? '完成' : item.status ?? ''}</span>
        {item.durationMs !== undefined && <small>{formatDuration(item.durationMs)}</small>}
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
      </button>
      {open && (
        <div className="tool-card-body">
          <ToolCallDetails item={item} />
        </div>
      )}
    </article>
  )
}

function FileChangeItem({ item, cwd }: { item: ThreadItemEntry['item']; cwd: string }) {
  const [open, setOpen] = useState(false)
  const changes = Array.isArray(item.changes) ? item.changes : []
  return (
    <article className="tool-card file-card">
      <button type="button" className="tool-card-head" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <FileCode2 size={15} />
        <span>{changes.length ? `修改了 ${changes.length} 个文件` : '文件修改'}</span>
        <span>{item.status === 'inProgress' ? '应用中' : item.status ?? ''}</span>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
      </button>
      {open && (
        <div className="tool-card-body file-list">
          <ToolCallDetails item={item} />
          {changes.length ? changes.map((change, index) => {
            const path = String(change.path ?? '')
            return path ? (
              <button key={`${path}:${index}`} type="button" onClick={() => void runtime.openWorkspacePath('goland', cwd, path).catch(() => undefined)} title="打开文件">
                <code>{path}</code>
              </button>
            ) : <code key={`unknown:${index}`}>未知文件</code>
          }) : <p className="tool-empty">App Server 未提供可展示的文件列表</p>}
        </div>
      )}
    </article>
  )
}

function CollabAgentItem({ item, onOpenThread }: { item: ThreadItemEntry['item']; onOpenThread?: (threadId: string) => void }) {
  const receiverIds = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : []
  const states = item.agentsStates ?? {}
  return (
    <article className={`tool-card agent-activity-card ${item.status === 'failed' ? 'failed' : ''}`}>
      <div className="tool-card-head static-head">
        <GitFork size={14} />
        <span>{collabToolLabel(item.tool)}</span>
        <span>{activityStatusLabel(item.status)}</span>
      </div>
      <div className="tool-card-body agent-activity-body">
          <details><summary>调用详情</summary><ToolCallDetails item={item} /></details>
          {receiverIds.map((threadId) => {
            const state = states[threadId]
            return (
              <button key={threadId} type="button" onClick={() => onOpenThread?.(threadId)} disabled={!onOpenThread} title="打开子 Agent 会话">
                <span>{threadId.slice(0, 12)}</span>
                <small>{activityStatusLabel(state?.status)}</small>
                {state?.message && <em>{truncate(state.message, 80)}</em>}
              </button>
            )
          })}
      </div>
    </article>
  )
}

export function collabToolLabel(tool: unknown): string {
  const labels: Record<string, string> = {
    spawnAgent: '启动子 Agent', sendInput: '发送子 Agent 输入', resumeAgent: '恢复子 Agent', wait: '等待子 Agent',
    closeAgent: '关闭子 Agent', sendMessage: '通知子 Agent', followupTask: '追加子 Agent 任务', interruptAgent: '中断子 Agent', listAgents: '查看 Agent',
  }
  return labels[String(tool)] ?? '协作 Agent'
}

export function activityStatusLabel(status: unknown): string {
  if (status === 'unknown') return '状态未知'
  const labels: Record<string, string> = {
    pendingInit: '初始化中', inProgress: '进行中', running: '运行中', completed: '已完成', failed: '失败', errored: '出错', interrupted: '已中断', shutdown: '已关闭', notFound: '未找到',
  }
  return labels[String(status)] ?? String(status ?? '')
}

function McpItem({ item }: { item: ThreadItemEntry['item'] }) {
  const [open, setOpen] = useState(false)
  return (
    <article className={`tool-card mcp-card ${item.status === 'failed' ? 'failed' : ''}`}>
      <button type="button" className="tool-card-head" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <Command size={15} />
        <span>{inspectItem(item).name}</span>
        <span>{activityStatusLabel(item.status)}</span>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
      </button>
      {open && <div className="tool-card-body"><ToolCallDetails item={item} /></div>}
    </article>
  )
}

function ApprovalCard({ request, onAnswer }: { request: ApprovalRequest; onAnswer: (request: ApprovalRequest, decision: unknown) => void }) {
  const params = request.params
  const command = typeof params.command === 'string'
    ? params.command
    : Array.isArray(params.command) ? params.command.join(' ') : null
  const displayedCommand = command ? displayCommand(command) : null
  const reason = typeof params.reason === 'string' ? params.reason : null
  const decisions = request.method === 'item/commandExecution/requestApproval'
    ? Array.isArray(params.availableDecisions) && params.availableDecisions.length > 0 ? params.availableDecisions : ['accept', 'decline']
    : ['accept', 'decline']
  return (
    <article className="approval-card">
      <div className="approval-icon"><ShieldAlert size={18} /></div>
      <div className="approval-content">
        <h3>{request.method === 'item/fileChange/requestApproval' ? '需要确认文件修改' : '需要执行审批'}</h3>
        {displayedCommand && <code title={command ?? undefined}>{displayedCommand}</code>}
        {reason && <p>{reason}</p>}
        {!command && !reason && <p>App Server 请求确认该操作。</p>}
        <div className="approval-actions">
          {decisions.map((decision) => {
            const label = approvalLabel(decision)
            const accepting = ['accept', 'acceptForSession', 'approved'].includes(String(decision))
            return <button key={String(decision)} type="button" className={accepting ? 'approve' : 'deny'} onClick={() => onAnswer(request, decision)}>{label}</button>
          })}
        </div>
      </div>
    </article>
  )
}

function approvalLabel(value: unknown): string {
  if (value === 'accept') return '允许一次'
  if (value === 'acceptForSession') return '本会话允许'
  if (value === 'decline') return '拒绝'
  if (value === 'cancel') return '取消'
  return '确认'
}
