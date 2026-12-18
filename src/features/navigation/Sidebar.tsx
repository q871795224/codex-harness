import { conversationProviderLabels, nextConversationProvider, type ConversationProvider } from '../../core/domain/conversationProvider'
import harnessDevIcon from '../../../icon/codex-harness-dev.svg'
import harnessIcon from '../../../icon/codex-harness.svg'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { BrandRow } from './BrandRow'
import {
  Archive,
  ArchiveRestore,
  Bell,
  Bot,
  MessageSquareText,
  Network,
  Blocks,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  ChevronsDown,
  ChevronsUp,
  CirclePlus,
  Clock3,
  FolderGit2,
  Hourglass,
  LayoutList,
  ListTree,
  LoaderCircle,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  SlidersHorizontal,
} from 'lucide-react'
import type {
  Badge,
  NavigationLayout,
  Thread,
  ThreadSort,
  ThreadUiState,
  Workspace,
  WorkspaceSort,
} from '../../core/domain/codex'
import { isActive, MAX_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH, normalizeSidebarListSplitRatio, sortArchivedThreads, sortThreads, sortWorkspaces } from '../../core/domain/codex'
import { relativeTime, truncate } from '../../core/domain/format'
import { resolveThreadBadge } from './threadBadge'
import { visibleThreadOrder, visibleThreads } from './visibleThreads'
import { relayTree, withRelayChildren } from './relayTree'
import { threadFamilyColors, THREAD_FAMILY_HUES } from './threadFamilyColors'
import type { ClaudeRuntimeStatus } from '../../core/claude/types'
import { NumberBadge } from '../../components/NumberBadge'
import { useModifierKey } from '../../hooks/useModifierKey'

interface SidebarProps {
  onSwitchView?: () => void
  workspaces: Workspace[]
  threads: Thread[]
  threadRoots: Record<string, string | null>
  threadStates: Record<string, ThreadUiState>
  workingThreadIds: Record<string, boolean>
  waitingThreadIds?: Record<string, boolean>
  delayedSendThreadIds?: Record<string, boolean>
  selectedThreadId: string | null
  viewMode: 'active' | 'archived'
  navigationLayout: NavigationLayout
  threadSort: ThreadSort
  workspaceSort: WorkspaceSort
  manualThreadOrder: string[]
  sidebarUnpinnedCount?: number
  pinnedThreadIds: string[]
  pinnedWorkspaceRoots: string[]
  sidebarWidth: number
  sidebarCollapsed: boolean
  sidebarListSplitRatio: number
  creatingThread: boolean
  archivingOldThreads: boolean
  onSelectThread: (threadId: string) => void
  onSelectWorkspace: (root: string) => void
  onArchiveOldThreads: () => void
  onNewThread: (provider?: ConversationProvider) => void
  onNewRelayThread?: (provider: ConversationProvider) => void
  newThreadProvider: ConversationProvider
  onToggleNewThreadProvider: () => void
  claudeStatus?: ClaudeRuntimeStatus | null
  onSearch: (term: string) => void
  onRefresh: () => void
  onViewMode: (mode: 'active' | 'archived') => void
  onNavigationLayout: (layout: NavigationLayout) => void
  onThreadSort: (sort: ThreadSort) => void
  onWorkspaceSort: (sort: WorkspaceSort) => void
  onManualThreadOrder: (order: string[]) => void
  onToggleThreadPinned: (threadId: string) => void
  onToggleWorkspacePinned: (workspaceRoot: string) => void
  onSidebarWidth: (width: number) => void
  onSidebarListSplitRatio: (ratio: number) => void
  onOpenNotifications?: () => void
  onMarkAllNotificationsRead?: () => void
  notificationsOpen?: boolean
  unreadNotifications?: number
  onOpenSettings: () => void
  onOpenPlugins: () => void
  onVisibleThreadOrder: (threadIds: string[]) => void
}

export function Sidebar({
  onSwitchView,
  workspaces,
  threads,
  threadRoots,
  threadStates,
  workingThreadIds,
  waitingThreadIds = {},
  delayedSendThreadIds = {},
  selectedThreadId,
  viewMode,
  navigationLayout,
  threadSort,
  workspaceSort,
  manualThreadOrder,
  sidebarUnpinnedCount = 1,
  pinnedThreadIds,
  pinnedWorkspaceRoots,
  sidebarWidth,
  sidebarCollapsed,
  sidebarListSplitRatio,
  creatingThread,
  archivingOldThreads,
  onSelectThread,
  onSelectWorkspace,
  onArchiveOldThreads,
  onNewThread,
  onNewRelayThread,
  newThreadProvider,
  onToggleNewThreadProvider,
  claudeStatus = null,
  onSearch,
  onRefresh,
  onViewMode,
  onNavigationLayout,
  onThreadSort,
  onWorkspaceSort,
  onManualThreadOrder,
  onToggleThreadPinned,
  onToggleWorkspacePinned,
  onSidebarWidth,
  onSidebarListSplitRatio,
  onOpenNotifications,
  onMarkAllNotificationsRead,
  notificationsOpen,
  unreadNotifications = 0,
  onOpenSettings,
  onOpenPlugins,
  onVisibleThreadOrder,
}: SidebarProps) {
  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [highlightedWorkspaceRoot, setHighlightedWorkspaceRoot] = useState<string | null>(null)
  const [visibleCounts, setVisibleCounts] = useState<Record<string, number>>({})
  const [optionsOpen, setOptionsOpen] = useState(false)
  const [resizing, setResizing] = useState(false)
  const [previewWidth, setPreviewWidth] = useState<number | null>(null)
  const [splitResizing, setSplitResizing] = useState(false)
  const [previewSplitRatio, setPreviewSplitRatio] = useState<number | null>(null)
  const [dragPreviewOrder, setDragPreviewOrder] = useState<string[] | null>(null)
  const [, setRelativeTimeTick] = useState(0)
  const [draggedThreadId, setDraggedThreadId] = useState<string | null>(null)
  const [threadDrop, setThreadDrop] = useState<{ id: string; edge: 'before' | 'after' } | null>(null)
  const claudeAvailable = Boolean(claudeStatus?.available)
  const nextProvider = nextConversationProvider(newThreadProvider, claudeAvailable)
  const onSearchRef = useRef(onSearch)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const searchStarted = useRef(false)
  const resizeStart = useRef<{ clientX: number; width: number } | null>(null)
  const resizedWidth = useRef<number | null>(null)
  const splitResizeStart = useRef<{ clientY: number; ratio: number; containerHeight: number } | null>(null)
  const resizedSplitRatio = useRef<number | null>(null)
  const threadDrag = useRef<{ id: string; groupKey: string; pointerId: number; startX: number; startY: number; moved: boolean; preview: string[] | null } | null>(null)
  const suppressThreadClick = useRef(false)

  useEffect(() => {
    onSearchRef.current = onSearch
  }, [onSearch])

  useEffect(() => {
    const timer = window.setInterval(() => setRelativeTimeTick((current) => current + 1), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!searchOpen) return
    searchInputRef.current?.focus()
  }, [searchOpen])

  useEffect(() => {
    // Do not re-query after every sidebar re-render. The initial session list is already
    // loaded by the Harness bootstrap; later changes are genuine user searches only.
    if (!searchStarted.current) {
      searchStarted.current = true
      return undefined
    }
    const timeout = window.setTimeout(() => onSearchRef.current(query), 180)
    return () => window.clearTimeout(timeout)
  }, [query])

  useEffect(() => {
    const clearWorkspaceHighlight = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('.workspace-row:not(.static)')) return
      setHighlightedWorkspaceRoot(null)
    }
    window.addEventListener('pointerdown', clearWorkspaceHighlight)
    return () => window.removeEventListener('pointerdown', clearWorkspaceHighlight)
  }, [])

  useEffect(() => {
    if (!resizing) return undefined

    const resize = (event: PointerEvent) => {
      const start = resizeStart.current
      if (!start) return
      const width = Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, start.width + event.clientX - start.clientX))
      resizedWidth.current = width
      setPreviewWidth(width)
    }
    const finishResize = () => {
      const width = resizedWidth.current
      resizeStart.current = null
      resizedWidth.current = null
      setPreviewWidth(null)
      setResizing(false)
      if (width !== null) onSidebarWidth(width)
    }

    document.body.classList.add('sidebar-resizing')
    window.addEventListener('pointermove', resize)
    window.addEventListener('pointerup', finishResize)
    window.addEventListener('pointercancel', finishResize)
    return () => {
      document.body.classList.remove('sidebar-resizing')
      window.removeEventListener('pointermove', resize)
      window.removeEventListener('pointerup', finishResize)
      window.removeEventListener('pointercancel', finishResize)
    }
  }, [onSidebarWidth, resizing])

  useEffect(() => {
    if (!splitResizing) return undefined

    const resize = (event: PointerEvent) => {
      const start = splitResizeStart.current
      if (!start || start.containerHeight <= 0) return
      const ratio = normalizeSidebarListSplitRatio(start.ratio + (event.clientY - start.clientY) / start.containerHeight)
      resizedSplitRatio.current = ratio
      setPreviewSplitRatio(ratio)
    }
    const finishResize = () => {
      const ratio = resizedSplitRatio.current
      splitResizeStart.current = null
      resizedSplitRatio.current = null
      setPreviewSplitRatio(null)
      setSplitResizing(false)
      if (ratio !== null) onSidebarListSplitRatio(ratio)
    }

    document.body.classList.add('sidebar-split-resizing')
    window.addEventListener('pointermove', resize)
    window.addEventListener('pointerup', finishResize)
    window.addEventListener('pointercancel', finishResize)
    return () => {
      document.body.classList.remove('sidebar-split-resizing')
      window.removeEventListener('pointermove', resize)
      window.removeEventListener('pointerup', finishResize)
      window.removeEventListener('pointercancel', finishResize)
    }
  }, [onSidebarListSplitRatio, splitResizing])

  const orderedThreads = useMemo(
    () => viewMode === 'archived'
      ? sortArchivedThreads(threads, pinnedThreadIds)
      : sortThreads(threads, threadSort, dragPreviewOrder ?? manualThreadOrder, pinnedThreadIds),
    [dragPreviewOrder, manualThreadOrder, pinnedThreadIds, threadSort, threads, viewMode],
  )

  // Relay children are nested under their parent row instead of their own workspace group.
  const tree = useMemo(() => relayTree(orderedThreads), [orderedThreads])
  const rootThreads = tree.roots
  const familyAssignments = useRef(new Map<string, number>())
  const familyColors = useMemo(() => threadFamilyColors(orderedThreads, familyAssignments.current), [orderedThreads])
  useEffect(() => { familyAssignments.current = familyColors.assignments }, [familyColors])

  const orderedWorkspaces = useMemo(
    () => sortWorkspaces(workspaces, workspaceSort, threads, threadRoots, pinnedWorkspaceRoots),
    [pinnedWorkspaceRoots, threadRoots, threads, workspaceSort, workspaces],
  )

  const grouped = useMemo(() => {
    const byRoot = new Map<string, Thread[]>()
    const unsorted: Thread[] = []
    const roots = new Set(orderedWorkspaces.map((workspace) => workspace.root))
    for (const thread of rootThreads) {
      if (thread.provider === 'superbot') continue
      const root = threadRoots[thread.id]
      if (root && roots.has(root)) byRoot.set(root, [...(byRoot.get(root) ?? []), thread])
      else unsorted.push(thread)
    }
    return { byRoot, unsorted }
  }, [rootThreads, orderedWorkspaces, threadRoots])

  const providerSplit = useMemo(() => splitThreadsByProvider(rootThreads), [rootThreads])
  const listSections = useMemo(() => {
    const sections: { key: string; threads: Thread[] }[] = [{ key: 'all.codex', threads: providerSplit.codex }]
    if (providerSplit.claude.length > 0) sections.push({ key: 'all.claude', threads: providerSplit.claude })
    if (providerSplit.superbot.length > 0) sections.push({ key: 'all.superbot', threads: providerSplit.superbot })
    return sections
  }, [providerSplit])

  const allWorkspacesExpanded = orderedWorkspaces.length > 0 && orderedWorkspaces.every((workspace) => expanded[workspace.root] ?? true)
  const visibleThreadIds = useMemo(() => {
    const ids = visibleThreadOrder({
    layout: navigationLayout,
    orderedThreads: rootThreads,
    orderedWorkspaceRoots: orderedWorkspaces.map((workspace) => workspace.root),
    groupedByRoot: grouped.byRoot,
    unsorted: grouped.unsorted,
    expanded,
    visibleCounts,
    sidebarUnpinnedCount,
    pinnedThreadIds,
    listSections,
    })
    const rootIds = navigationLayout === 'list' ? ids : [...ids, ...visibleThreads(providerSplit.superbot, visibleCounts['all.superbot'], undefined, pinnedThreadIds, sidebarUnpinnedCount).map(t => t.id)]
    return withRelayChildren(rootIds, tree.childrenOf)
  }, [expanded, grouped, listSections, navigationLayout, rootThreads, orderedWorkspaces, pinnedThreadIds, sidebarUnpinnedCount, visibleCounts, providerSplit.superbot, tree.childrenOf])

  useEffect(() => onVisibleThreadOrder(visibleThreadIds), [onVisibleThreadOrder, visibleThreadIds])

  const metaPressed = useModifierKey('Meta')
  const threadNumberById = useMemo(() => {
    const map = new Map<string, number>()
    visibleThreadIds.slice(0, 9).forEach((id, index) => {
      map.set(id, index + 1)
    })
    return map
  }, [visibleThreadIds])

  const toggleAllWorkspaces = () => {
    const nextValue = !allWorkspacesExpanded
    setExpanded(Object.fromEntries(orderedWorkspaces.map((workspace) => [workspace.root, nextValue])))
  }

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    resizeStart.current = { clientX: event.clientX, width: sidebarWidth }
    resizedWidth.current = sidebarWidth
    setPreviewWidth(sidebarWidth)
    event.currentTarget.setPointerCapture(event.pointerId)
    setResizing(true)
  }

  const displayedSidebarWidth = previewWidth ?? sidebarWidth
  const displayedSplitRatio = previewSplitRatio ?? sidebarListSplitRatio

  const startSplitResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const container = event.currentTarget.parentElement
    const containerHeight = container?.getBoundingClientRect().height ?? 0
    if (!containerHeight) return
    splitResizeStart.current = { clientY: event.clientY, ratio: displayedSplitRatio, containerHeight }
    resizedSplitRatio.current = displayedSplitRatio
    setPreviewSplitRatio(displayedSplitRatio)
    event.currentTarget.setPointerCapture(event.pointerId)
    setSplitResizing(true)
  }

  const sectionLabel = navigationLayout === 'workspace'
    ? workspaceSort === 'recent' ? '最近工作区' : '工作区'
    : '会话'

  const closeSearch = () => {
    setQuery('')
    setSearchOpen(false)
  }

  const resizeWithKeyboard = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 32 : 16
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      onSidebarWidth(sidebarWidth - step)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      onSidebarWidth(sidebarWidth + step)
    } else if (event.key === 'Home') {
      event.preventDefault()
      onSidebarWidth(MIN_SIDEBAR_WIDTH)
    } else if (event.key === 'End') {
      event.preventDefault()
      onSidebarWidth(MAX_SIDEBAR_WIDTH)
    }
  }

  const startThreadDrag = (event: ReactPointerEvent<HTMLButtonElement>, threadId: string, groupKey: string) => {
    if (viewMode === 'archived' || threadSort !== 'manual' || event.button !== 0) return
    threadDrag.current = { id: threadId, groupKey, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, moved: false, preview: null }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const previewThreadDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = threadDrag.current
    if (!drag) return
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return
    if (!drag.moved) {
      drag.moved = true
      setDraggedThreadId(drag.id)
    }
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-thread-sort-id]')
    const targetId = target?.dataset.threadSortId
    const targetGroup = target?.closest<HTMLElement>('[data-workspace-group]')?.dataset.workspaceGroup
    if (!target || !targetId || targetGroup !== drag.groupKey || targetId === drag.id) return
    const bounds = target.getBoundingClientRect()
    const edge = event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after'
    if (threadDrop?.id === targetId && threadDrop.edge === edge) return
    const base = drag.preview ?? orderedThreads.map((thread) => thread.id)
    const next = reorderThreadIds(base, drag.id, targetId, edge)
    drag.preview = next
    setDragPreviewOrder(next)
    setThreadDrop({ id: targetId, edge })
  }

  const finishThreadDrag = (event: ReactPointerEvent<HTMLButtonElement>, commit: boolean) => {
    const drag = threadDrag.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (drag.moved) {
      suppressThreadClick.current = true
      window.setTimeout(() => { suppressThreadClick.current = false }, 0)
      if (commit && drag.preview) {
        const visibleIds = new Set(drag.preview)
        onManualThreadOrder([...drag.preview, ...manualThreadOrder.filter((id) => !visibleIds.has(id))])
      }
    }
    threadDrag.current = null
    setDragPreviewOrder(null)
    setDraggedThreadId(null)
    setThreadDrop(null)
  }

  const renderThreadList = (items: Thread[], groupKey: string) => (
    <ThreadList
      threads={items}
      relayChildren={tree.childrenOf}
      familyColors={familyColors.colors}
      states={threadStates}
      workingThreadIds={workingThreadIds}
      waitingThreadIds={waitingThreadIds}
      delayedSendThreadIds={delayedSendThreadIds}
      selectedThreadId={selectedThreadId}
      onSelect={onSelectThread}
      groupKey={groupKey}
      visibleCount={visibleCounts[groupKey]}
      manualSort={viewMode === 'active' && threadSort === 'manual'}
      archived={viewMode === 'archived'}
      sidebarUnpinnedCount={sidebarUnpinnedCount}
      pinnedThreadIds={pinnedThreadIds}
      draggedThreadId={draggedThreadId}
      threadDrop={threadDrop}
      onPointerStart={startThreadDrag}
      onPointerMove={previewThreadDrag}
      onPointerFinish={finishThreadDrag}
      suppressClick={() => suppressThreadClick.current}
      onTogglePinned={onToggleThreadPinned}
      onShowMore={() => setVisibleCounts((current) => ({
        ...current,
        [groupKey]: visibleThreads(items, current[groupKey], undefined, pinnedThreadIds, sidebarUnpinnedCount).length + 5,
      }))}
      showNumberHint={metaPressed}
      threadNumberById={threadNumberById}
    />
  )

  if (sidebarCollapsed) {
    return <aside className="sidebar sidebar-collapsed" aria-label="已收起的工作区与会话" />
  }

  return (
    <aside
      className={`sidebar ${resizing ? 'resizing' : ''}`}
      aria-label="工作区与会话"
      style={{ '--sidebar-width': `${displayedSidebarWidth}px` } as CSSProperties}
    >
      <BrandRow view="conversation" onSwitchView={onSwitchView} />

      <div className="new-chat-split">
        <button className="new-chat-button" type="button" onClick={() => onNewThread(newThreadProvider)} disabled={creatingThread || (newThreadProvider === 'claude' && !claudeAvailable)}>
          {creatingThread ? <LoaderCircle size={16} className="spin" /> : <CirclePlus size={17} />}
          新会话
        </button>
        {onNewRelayThread && (
          <button className="new-chat-provider new-chat-relay" type="button" onClick={() => onNewRelayThread(newThreadProvider)} disabled={creatingThread}
            aria-label="新建路由会话" title={newThreadProvider === 'superbot'
              ? 'Superbot 暂不支持路由会话'
              : `新建 ${conversationProviderLabels[newThreadProvider]} 路由会话`}>
            <Network size={16} aria-hidden />
          </button>
        )}
        <button className="new-chat-provider" type="button" onClick={onToggleNewThreadProvider} disabled={creatingThread}
          aria-label={`切换到 ${conversationProviderLabels[nextProvider]} 新会话`}
          title={`${conversationProviderLabels[newThreadProvider]} · 点击切换到 ${conversationProviderLabels[nextProvider]}`}>
          {newThreadProvider === 'codex'
            ? <img className="new-chat-provider-icon" src={import.meta.env.MODE === 'dev' ? harnessDevIcon : harnessIcon} alt="Codex" />
            : newThreadProvider === 'claude' ? <Sparkles size={16} aria-hidden /> : <Bot size={16} aria-hidden />}
        </button>
      </div>

      <div className={`sidebar-scroll ${navigationLayout === 'list' && providerSplit.claude.length > 0 ? 'split-mode' : ''}`}>
        <div className={`sidebar-section-heading ${searchOpen ? 'searching' : ''}`}>
          {searchOpen ? (
            <div className="sidebar-search">
              <Search size={15} aria-hidden />
              <input
                ref={searchInputRef}
                aria-label="搜索会话"
                placeholder="搜索会话"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') closeSearch()
                }}
              />
              <button type="button" onClick={closeSearch} aria-label="关闭搜索">×</button>
            </div>
          ) : (
            <button className="sidebar-search-trigger" type="button" onClick={() => setSearchOpen(true)} aria-label={`搜索${sectionLabel}中的会话`}>
              <Search size={15} aria-hidden />
              <span>{sectionLabel}</span>
            </button>
          )}
          <div className="heading-actions">
            {navigationLayout === 'workspace' && orderedWorkspaces.length > 0 && (
              <button
                type="button"
                title={allWorkspacesExpanded ? '折叠全部工作区' : '展开全部工作区'}
                aria-label={allWorkspacesExpanded ? '折叠全部工作区' : '展开全部工作区'}
                onClick={toggleAllWorkspaces}
              >
                {allWorkspacesExpanded ? <ChevronsUp size={15} /> : <ChevronsDown size={15} />}
              </button>
            )}
            <button type="button" title="视图与排序" onClick={() => setOptionsOpen((open) => !open)} aria-expanded={optionsOpen}>
              <SlidersHorizontal size={15} />
            </button>
            <button type="button" title="刷新会话" onClick={onRefresh}><RefreshCw size={15} /></button>
            {optionsOpen && (
              <div className="navigation-options" role="dialog" aria-label="会话视图与排序">
                <p>视图</p>
                <button type="button" className={navigationLayout === 'workspace' ? 'selected' : ''} onClick={() => { onNavigationLayout('workspace'); setOptionsOpen(false) }}>
                  <ListTree size={15} />按工作区
                </button>
                <button type="button" className={navigationLayout === 'list' ? 'selected' : ''} onClick={() => { onNavigationLayout('list'); setOptionsOpen(false) }}>
                  <LayoutList size={15} />单列表
                </button>
                {navigationLayout === 'workspace' && (
                  <>
                    <p>工作区</p>
                    <button type="button" className={workspaceSort === 'stable' ? 'selected' : ''} onClick={() => { onWorkspaceSort('stable'); setOptionsOpen(false) }}>
                      <ListTree size={15} />固定顺序
                    </button>
                    <button type="button" className={workspaceSort === 'recent' ? 'selected' : ''} onClick={() => { onWorkspaceSort('recent'); setOptionsOpen(false) }}>
                      <Clock3 size={15} />最近会话
                    </button>
                  </>
                )}
                <p>会话排序</p>
                {viewMode === 'archived' ? (
                  <button type="button" className="selected" disabled>最近归档</button>
                ) : (
                  <>
                    <button type="button" className={threadSort === 'recent' ? 'selected' : ''} onClick={() => { onThreadSort('recent'); setOptionsOpen(false) }}>
                      最近更新
                    </button>
                    <button type="button" className={threadSort === 'manual' ? 'selected' : ''} onClick={() => { onThreadSort('manual'); setOptionsOpen(false) }}>
                      手动排序
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {workspaces.length === 0 && providerSplit.superbot.length === 0 && viewMode === 'active' && (
          <div className="workspace-empty static">
            <FolderGit2 size={18} />
            <span>暂无 Git 主工作区</span>
            <small>请从新会话中选择目录</small>
          </div>
        )}

        {navigationLayout === 'list' ? (
          providerSplit.claude.length > 0 ? (
            <div className={`sidebar-split-list ${splitResizing ? 'resizing' : ''}`}>
              <section className="workspace-group single-list-group sidebar-split-pane" style={{ flexGrow: displayedSplitRatio, flexBasis: 0 }}>
                <div className="workspace-row static">
                  <LayoutList size={16} />
                  <span>Codex</span>
                  <em>{providerSplit.codex.length || ''}</em>
                </div>
                {renderThreadList(providerSplit.codex, 'all.codex')}
              </section>
              <div
                className="sidebar-split-handle"
                role="separator"
                aria-label="调整 Codex 与 Cloud Code 会话列表的比例"
                aria-orientation="horizontal"
                aria-valuemin={20}
                aria-valuemax={80}
                aria-valuenow={Math.round(displayedSplitRatio * 100)}
                tabIndex={0}
                onPointerDown={startSplitResize}
                onKeyDown={(event) => {
                  const step = event.shiftKey ? 0.1 : 0.05
                  if (event.key === 'ArrowUp') { event.preventDefault(); onSidebarListSplitRatio(displayedSplitRatio - step) }
                  else if (event.key === 'ArrowDown') { event.preventDefault(); onSidebarListSplitRatio(displayedSplitRatio + step) }
                }}
              />
              <section className="workspace-group single-list-group sidebar-split-pane" style={{ flexGrow: 1 - displayedSplitRatio, flexBasis: 0 }}>
                <div className="workspace-row static">
                  <Sparkles size={16} />
                  <span>Claude Code</span>
                  <em>{providerSplit.claude.length}</em>
                </div>
                {renderThreadList(providerSplit.claude, 'all.claude')}
              </section>
            </div>
          ) : (
            <section className="workspace-group single-list-group">
              <div className="workspace-row static">
                <LayoutList size={16} />
                <span>Codex</span>
                <em>{providerSplit.codex.length || ''}</em>
              </div>
              {renderThreadList(providerSplit.codex, 'all.codex')}
            </section>
          )
        ) : (
          <>
            {orderedWorkspaces.map((workspace) => {
              const isExpanded = expanded[workspace.root] ?? true
              const workspaceThreads = grouped.byRoot.get(workspace.root) ?? []
              const pinned = pinnedWorkspaceRoots.includes(workspace.root)
              return (
                <section className="workspace-group" key={workspace.root}>
                  <div className="workspace-row-shell">
                    <button
                      type="button"
                      className={`workspace-row ${highlightedWorkspaceRoot === workspace.root ? 'selected' : ''}${pinned ? ' pinned' : ''}`}
                      onClick={() => {
                        setHighlightedWorkspaceRoot(workspace.root)
                        onSelectWorkspace(workspace.root)
                        setExpanded((current) => ({ ...current, [workspace.root]: !(current[workspace.root] ?? true) }))
                      }}
                      title={workspace.root}
                    >
                      {isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                      {pinned && <i className="pinned-marker" aria-hidden />}
                      <FolderGit2 size={16} />
                      <span>{workspace.name}</span>
                      <em>{workspaceThreads.length || ''}</em>
                    </button>
                    <SidebarPinButton
                      pinned={pinned}
                      subject="工作区"
                      onToggle={() => onToggleWorkspacePinned(workspace.root)}
                    />
                  </div>
                  {isExpanded && renderThreadList(workspaceThreads, workspace.root)}
                </section>
              )
            })}

            {grouped.unsorted.length > 0 && (
              <section className="workspace-group unsorted-group">
                <div className="workspace-row static">
                  <FolderGit2 size={16} />
                  <span>未分组</span>
                  <em>{grouped.unsorted.length}</em>
                </div>
                {renderThreadList(grouped.unsorted, 'unsorted')}
              </section>
            )}
          </>
        )}
        {providerSplit.superbot.length > 0 && <section className="workspace-group single-list-group">
          <div className="workspace-row static"><Bot size={16} /><span>Superbot</span><em>{providerSplit.superbot.length}</em></div>
          {renderThreadList(providerSplit.superbot, 'all.superbot')}
        </section>}

      </div>

      <div className="sidebar-footer">
        {onOpenNotifications && (
          <div className="notification-split">
            <button
              type="button"
              data-notification-toggle
              className={`notification-nav${onMarkAllNotificationsRead ? '' : ' solo'}${notificationsOpen ? ' active' : ''}`}
              onClick={onOpenNotifications}
            >
              <Bell size={16} />通知中心{unreadNotifications > 0 && <b>{unreadNotifications}</b>}
            </button>
            {onMarkAllNotificationsRead && (
              <button
                type="button"
                className="notification-clear-button"
                title="全部标为已读"
                aria-label="全部标为已读"
                onClick={onMarkAllNotificationsRead}
                disabled={unreadNotifications === 0}
              >
                <CheckCheck size={15} />
              </button>
            )}
          </div>
        )}
        <div className="archive-split">
          <button
            type="button"
            className={`archive-toggle ${viewMode === 'archived' ? 'active solo' : ''}`}
            title={viewMode === 'active' ? '归档不会删除会话，可随时在这里恢复。' : '返回未归档会话'}
            onClick={() => onViewMode(viewMode === 'active' ? 'archived' : 'active')}
          >
            {viewMode === 'active' ? <Archive size={16} /> : <ArchiveRestore size={16} />}
            {viewMode === 'active' ? '已归档会话' : '返回会话'}
          </button>
          {viewMode === 'active' && (
            <button
              type="button"
              className="archive-old-button"
              title="归档 3 天前未置顶的 Codex 会话"
              aria-label="归档 3 天前未置顶的 Codex 会话"
              onClick={onArchiveOldThreads}
              disabled={archivingOldThreads}
            >
              {archivingOldThreads ? <LoaderCircle className="spin" size={15} /> : <Archive size={15} />}
            </button>
          )}
        </div>
        <div className="settings-split">
          <button type="button" className="settings-toggle" onClick={onOpenSettings}>
            <Settings2 size={16} />
            设置
          </button>
          <button type="button" className="plugins-toggle" onClick={onOpenPlugins} title="插件" aria-label="打开插件">
            <Blocks size={16} />
          </button>
        </div>
      </div>
      <div
        className="sidebar-resize-handle"
        role="separator"
        aria-label="调整侧边栏宽度"
        aria-orientation="vertical"
        aria-valuemin={MIN_SIDEBAR_WIDTH}
        aria-valuemax={MAX_SIDEBAR_WIDTH}
        aria-valuenow={displayedSidebarWidth}
        tabIndex={0}
        onPointerDown={startResize}
        onKeyDown={resizeWithKeyboard}
      />
    </aside>
  )
}

export function claudeProviderDescription(status: ClaudeRuntimeStatus | null): string {
  if (!status) return 'Provider 状态检查中'
  if (!status.available) return 'Claude Provider 不可用'
  if (status.running && status.managed) return 'AIS Switch · Provider 已连接'
  if (status.running) return 'AIS Switch · Provider 已连接（按需）'
  if (status.managed) return 'AIS Switch · Provider 启动中'
  return 'AIS Switch · Provider 待连接'
}

function ThreadList({
  threads,
  states,
  workingThreadIds,
  waitingThreadIds,
  delayedSendThreadIds,
  selectedThreadId,
  onSelect,
  groupKey,
  visibleCount,
  manualSort,
  archived,
  sidebarUnpinnedCount = 1,
  pinnedThreadIds,
  draggedThreadId,
  threadDrop,
  onPointerStart,
  onPointerMove,
  onPointerFinish,
  suppressClick,
  onTogglePinned,
  onShowMore,
  showNumberHint,
  threadNumberById,
  relayChildren,
  familyColors,
}: {
  threads: Thread[]
  relayChildren?: Map<string, Thread[]>
  familyColors: Map<string, number>
  states: Record<string, ThreadUiState>
  workingThreadIds: Record<string, boolean>
  waitingThreadIds: Record<string, boolean>
  delayedSendThreadIds: Record<string, boolean>
  selectedThreadId: string | null
  onSelect: (threadId: string) => void
  groupKey: string
  visibleCount: number | undefined
  manualSort: boolean
  archived: boolean
  sidebarUnpinnedCount?: number
  pinnedThreadIds: string[]
  draggedThreadId: string | null
  threadDrop: { id: string; edge: 'before' | 'after' } | null
  onPointerStart: (event: ReactPointerEvent<HTMLButtonElement>, threadId: string, groupKey: string) => void
  onPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => void
  onPointerFinish: (event: ReactPointerEvent<HTMLButtonElement>, commit: boolean) => void
  suppressClick: () => boolean
  onTogglePinned: (threadId: string) => void
  onShowMore: () => void
  showNumberHint: boolean
  threadNumberById: Map<string, number>
}) {
  if (threads.length === 0) return <p className="empty-thread-list">暂无会话</p>
  const shownThreads = visibleThreads(threads, visibleCount, undefined, pinnedThreadIds, sidebarUnpinnedCount)
  return (
    <div className="thread-list" data-workspace-group={groupKey}>
      {shownThreads.flatMap((root) => [root, ...(relayChildren?.get(root.id) ?? [])].map((thread) => {
        const nested = thread.id !== root.id
        const badge = resolveThreadBadge(thread, states[thread.id]?.badge ?? null, workingThreadIds[thread.id] === true, waitingThreadIds[thread.id] === true)
        const pinned = pinnedThreadIds.includes(thread.id)
        const numberHint = threadNumberById.get(thread.id)
        const familyColor = familyColors.get(thread.id)
        return (
          <div className="thread-row-shell" key={thread.id}>
            <button
              type="button"
              data-thread-sort-id={thread.id}
              className={`thread-row ${familyColor !== undefined ? 'thread-family ' : ''}${nested ? 'relay-child ' : ''}${selectedThreadId === thread.id ? 'selected' : ''} ${manualSort && !nested ? 'manual-sort' : ''}${pinned ? ' pinned' : ''}${draggedThreadId === thread.id ? ' dragging' : ''}${threadDrop?.id === thread.id && draggedThreadId !== thread.id ? ` drop-${threadDrop.edge}` : ''}`}
              style={familyColor === undefined ? undefined : { '--thread-family-hue': THREAD_FAMILY_HUES[familyColor] } as CSSProperties}
              onClick={(event) => {
                if (suppressClick()) event.preventDefault()
                else onSelect(thread.id)
              }}
              onPointerDown={nested ? undefined : (event) => onPointerStart(event, thread.id, groupKey)}
              onPointerMove={onPointerMove}
              onPointerUp={(event) => onPointerFinish(event, true)}
              onPointerCancel={(event) => onPointerFinish(event, false)}
              title={thread.name || thread.preview || '新会话'}
            >
              {pinned && <i className="pinned-marker" aria-hidden />}
              <StatusDot badge={badge} delayedSend={delayedSendThreadIds[thread.id]} />
              <NumberBadge number={numberHint ?? 0} visible={showNumberHint && numberHint !== undefined} />
              {thread.channelSource === 'seatalk' && <MessageSquareText size={12} aria-label="SeaTalk 会话" />}
              {thread.harnessRelay && <Network size={12} aria-label="路由会话" />}
              <span className="thread-row-title">{truncate(thread.name || thread.preview || '新会话', 42)}</span>
              <time title={archived ? '归档时间' : undefined}>{archived
                ? thread.archivedAt == null ? '已归档' : relativeTime(thread.archivedAt)
                : badge === 'approval' ? '等待处理' : workingThreadIds[thread.id] || isActive(thread.status) ? '运行中' : relativeTime(thread.recencyAt ?? thread.updatedAt)}</time>
            </button>
            <SidebarPinButton
              pinned={pinned}
              subject="会话"
              onToggle={() => onTogglePinned(thread.id)}
            />
          </div>
        )
      }))}
      {shownThreads.length < threads.length && (
        <button className="show-more-sessions" type="button" onClick={onShowMore}>
          显示更多（+{Math.min(5, threads.length - shownThreads.length)}）
        </button>
      )}
    </div>
  )
}

function SidebarPinButton({ pinned, subject, onToggle }: { pinned: boolean; subject: string; onToggle: () => void }) {
  const label = `${pinned ? '取消置顶' : '置顶'}${subject}`
  return (
    <button
      type="button"
      className={`sidebar-row-pin ${pinned ? 'pinned' : ''}`}
      title={label}
      aria-label={label}
      aria-pressed={pinned}
      onClick={onToggle}
    >
      {pinned ? <PinOff size={14} /> : <Pin size={14} />}
    </button>
  )
}

export function splitThreadsByProvider(threads: Thread[]): { codex: Thread[]; claude: Thread[]; superbot: Thread[] } {
  const codex: Thread[] = []
  const claude: Thread[] = []
  const superbot: Thread[] = []
  for (const thread of threads) {
    if (thread.provider === 'superbot') superbot.push(thread)
    else if (thread.provider === 'claude') claude.push(thread)
    else codex.push(thread)
  }
  return { codex, claude, superbot }
}

export function reorderThreadIds(ids: string[], draggedId: string, targetId: string, edge: 'before' | 'after'): string[] {
  const next = [...ids]
  const from = next.indexOf(draggedId)
  if (from < 0 || !next.includes(targetId) || draggedId === targetId) return ids
  next.splice(from, 1)
  const target = next.indexOf(targetId)
  next.splice(target + (edge === 'after' ? 1 : 0), 0, draggedId)
  return next
}

export function StatusDot({ badge, delayedSend = false }: { badge: Badge; delayedSend?: boolean }) {
  if (delayedSend && badge !== 'approval' && badge !== 'error') {
    return <Hourglass className="status-dot delayed-send" size={12} aria-label="等待延迟发送"><title>等待延迟发送</title></Hourglass>
  }
  if (!badge) return <span className="status-dot empty" aria-hidden />
  if (badge === 'working') return <LoaderCircle className="status-dot working" size={12} aria-label="运行中" />
  return <span className={`status-dot ${badge}`} aria-label={badge === 'approval' ? '等待审批或回答' : badge === 'error' ? '发生错误' : '有新回复'} />
}
