import { ArrowLeft, ChevronDown } from 'lucide-react'
import type { Thread, ThreadUiState } from '../../core/domain/codex'
import { StatusDot } from './Sidebar'
import { relayNeighbors } from './relayTree'
import { resolveThreadBadge } from './threadBadge'

interface RelayDockProps {
  current: Thread | null
  threads: Thread[]
  threadStates: Record<string, ThreadUiState>
  workingThreadIds: Record<string, boolean>
  waitingThreadIds?: Record<string, boolean>
  onOpen: (threadId: string) => void
}

const titleOf = (thread: Thread) => thread.name || thread.preview || '新会话'

/** Right-side jump list: a relay shows its children, a child shows its relay. */
export function RelayDock({ current, threads, threadStates, workingThreadIds, waitingThreadIds = {}, onOpen }: RelayDockProps) {
  const { parent, children } = relayNeighbors(current, threads)
  if (!current || (!parent && children.length === 0)) return null
  const badgeOf = (thread: Thread) => resolveThreadBadge(thread, threadStates[thread.id]?.badge ?? null,
    workingThreadIds[thread.id] === true, waitingThreadIds[thread.id] === true)
  return (
    <nav className="relay-dock" aria-label={parent ? '所属路由会话' : '子会话'}>
      {parent ? (
        <button type="button" className="relay-dock-entry relay-dock-back" onClick={() => onOpen(parent.id)} title={`返回路由会话：${titleOf(parent)}`}>
          <ArrowLeft size={14} aria-hidden />
          <span className="relay-dock-back-text">
            <small>返回路由会话</small>
            <span className="relay-dock-parent-title"><StatusDot badge={badgeOf(parent)} /><span className="relay-dock-title">{titleOf(parent)}</span></span>
          </span>
        </button>
      ) : (
        <details key={current.id} open>
          <summary className="relay-dock-label">子会话 {children.length}<ChevronDown size={13} aria-hidden /></summary>
          <div className="relay-dock-entries">{children.map((child) => (
            <button key={child.id} type="button" className="relay-dock-entry" onClick={() => onOpen(child.id)} title={titleOf(child)}>
              <span className="relay-dock-status"><StatusDot badge={badgeOf(child)} /></span>
              <span className="relay-dock-title">{titleOf(child)}</span>
            </button>
          ))}</div>
        </details>
      )}
    </nav>
  )
}
