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
  nativeAgents?: Array<{ id: string; title: string; status: string; model?: string; effort?: string; tokens?: number }>
  nativeParentId?: string
  selectedAgentId?: string
  onOpenAgent?: (id: string) => void
  onBackFromAgent?: () => void
  onOpen: (threadId: string) => void
}

const titleOf = (thread: Thread) => thread.name || thread.preview || '新会话'

/** Right-side jump list: a relay shows its children, a child shows its relay. */
export function RelayDock({ current, threads, threadStates, workingThreadIds, waitingThreadIds = {}, nativeAgents = [], nativeParentId, selectedAgentId, onOpenAgent, onBackFromAgent, onOpen }: RelayDockProps) {
  const { parent, children } = relayNeighbors(current, threads)
  const nativeParent = threads.find((thread) => thread.id === nativeParentId)
  if (!current || (!parent && !nativeParentId && children.length === 0 && nativeAgents.length === 0)) return null
  const badgeOf = (thread: Thread) => resolveThreadBadge(thread, threadStates[thread.id]?.badge ?? null,
    workingThreadIds[thread.id] === true, waitingThreadIds[thread.id] === true)
  return (
    <nav className="relay-dock" aria-label={selectedAgentId || nativeParentId ? '子 Agent 导航' : parent ? '所属路由会话' : '子会话'}>
      {nativeParentId && <button type="button" className="relay-dock-entry relay-dock-back" onClick={() => onOpenAgent?.(nativeParentId)}>
        <ArrowLeft size={14} aria-hidden /><span className="relay-dock-back-text"><small>返回主会话</small>
          {nativeParent && <span className="relay-dock-parent-title">{titleOf(nativeParent)}</span>}
        </span>
      </button>}
      {selectedAgentId && <button type="button" className="relay-dock-entry relay-dock-back" onClick={onBackFromAgent} title={`返回主会话：${titleOf(current)}`}>
        <ArrowLeft size={14} /><span className="relay-dock-back-text"><small>返回主会话</small><span className="relay-dock-parent-title">{titleOf(current)}</span></span>
      </button>}
      {!selectedAgentId && (parent ? (
        <button type="button" className="relay-dock-entry relay-dock-back" onClick={() => onOpen(parent.id)} title={`返回路由会话：${titleOf(parent)}`}>
          <ArrowLeft size={14} aria-hidden />
          <span className="relay-dock-back-text">
            <small>返回路由会话</small>
            <span className="relay-dock-parent-title"><StatusDot badge={badgeOf(parent)} /><span className="relay-dock-title">{titleOf(parent)}</span></span>
          </span>
        </button>
      ) : children.length > 0 ? (
        <details key={current.id} open>
          <summary className="relay-dock-label">子会话 {children.length}<ChevronDown size={13} aria-hidden /></summary>
          <div className="relay-dock-entries">{children.map((child) => (
            <button key={child.id} type="button" className="relay-dock-entry" onClick={() => onOpen(child.id)} title={titleOf(child)}>
              <span className="relay-dock-status"><StatusDot badge={badgeOf(child)} /></span>
              <span className="relay-dock-title">{titleOf(child)}</span>
            </button>
          ))}</div>
        </details>
      ) : null)}
      {nativeAgents.length > 0 && <details open>
        <summary className="relay-dock-label">子 Agent {nativeAgents.length}<ChevronDown size={13} aria-hidden /></summary>
        <div className="relay-dock-entries">{nativeAgents.map(agent => <button key={agent.id} type="button"
          className="relay-dock-entry" title={agent.title} aria-current={selectedAgentId === agent.id ? 'page' : undefined}
          onClick={() => onOpenAgent?.(agent.id)}>
          <span className="relay-dock-status"><StatusDot badge={agent.status === 'running' || agent.status === 'inProgress' || agent.status === 'pendingInit' ? 'working' : agent.status === 'failed' || agent.status === 'errored' ? 'error' : agent.status === 'completed' ? 'success' : null} /></span>
          <span className="relay-dock-agent">
            <span className="relay-dock-title">{agent.title}</span>
            {(agent.model || agent.effort || agent.tokens !== undefined) && <small title={agent.tokens === undefined ? undefined : '子会话累计 token'}>
              {[agent.model, agent.effort, agent.tokens === undefined ? undefined : `${agent.tokens.toLocaleString()} tok`].filter(Boolean).join(' · ')}
            </small>}
          </span>
        </button>)}</div>
      </details>}
    </nav>
  )
}
