import { useEffect, useRef, useState } from 'react'
import { CircleStop } from 'lucide-react'
import type { Thread } from '../../core/domain/codex'
import type { ClaudeNativeAgent } from '../../core/claude/types'
import { hydrateClaudeHistory, type ClaudeHistoryDetail } from '../../core/claude/history'
import { runtime } from '../../core/runtime/bridge'
import { ConversationHeader, ConversationView } from '../conversation/ConversationView'
import { agentStatusLabel } from './NativeProgress'

export function NativeAgentView({ parent, agent, pendingApprovals, onBack }: {
  parent: Thread; agent: ClaudeNativeAgent; pendingApprovals: number; onBack: () => void
}) {
  const [history, setHistory] = useState<ClaudeHistoryDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [stopError, setStopError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [raw, setRaw] = useState(false)
  const refreshRef = useRef<() => void>(() => {})
  const running = agent.status === 'running'
  const unresolvedToolStatus = agent.status === 'completed' ? 'completed' : agent.status === 'unknown' ? 'unknown' : 'interrupted'
  useEffect(() => { if (!running) { setConfirm(false); setStopping(false) } }, [running])
  useEffect(() => {
    let disposed = false
    let loading = false
    const refresh = async () => {
      if (disposed || loading) return
      loading = true
      try {
        const result = await runtime.readClaudeAgentHistory(parent.id, parent.cwd, agent.id, parent.sessionId)
        if (!disposed) { setHistory(hydrateClaudeHistory(result.messages, { settleTools: !running, separateAssistantMessages: true, unresolvedToolStatus })); setError(null) }
      } catch (error) {
        if (!disposed) setError(error instanceof Error ? error.message : String(error))
      } finally { loading = false }
    }
    refreshRef.current = () => { void refresh() }
    void refresh()
    const timer = running ? window.setInterval(() => void refresh(), 1500) : undefined
    return () => { disposed = true; window.clearInterval(timer) }
  }, [parent.id, parent.cwd, parent.sessionId, agent.id, running, unresolvedToolStatus])
  const stop = async () => {
    setStopping(true); setStopError(null); setConfirm(false)
    try { await runtime.stopClaudeAgent(parent.id, agent.id) }
    catch (error) { setStopError(error instanceof Error ? error.message : String(error)); setStopping(false) }
  }
  const thread: Thread = { ...parent, id: `native-agent:${parent.id}:${agent.id}`, name: agent.title,
    canAcceptDirectInput: false, harnessRelay: false, harnessRelayParent: undefined }
  const turns = (history?.turns ?? []).map((turn, index, all) => index === all.length - 1
    ? { ...turn, status: running ? 'inProgress' as const : agent.status === 'stopped' ? 'interrupted' as const : agent.status === 'failed' ? 'failed' as const : turn.status,
      error: agent.status === 'failed' ? { message: agent.summary } : turn.error } : turn)
  const items = (history?.items ?? []).map((entry, index, all) => agent.status === 'completed' && index === all.length - 1 && entry.item.type === 'agentMessage'
    ? { ...entry, item: { ...entry.item, phase: 'final_answer' as const } } : entry)
  const workingTurnId = running ? turns.at(-1)?.id ?? null : null
  return <div className="native-agent-view">
    <ConversationHeader thread={thread} readOnly workspace={null} gitContextResolved={false}
      archived={false} isWorking={running} pinned={false} workspaceChanging={false} canChangeWorkspace={false}
      environmentLabel="Claude 子 Agent" onRename={() => {}} onArchive={() => {}} onUnarchive={() => {}}
      onTogglePinned={() => {}} onChooseWorkspace={() => {}} />
    <div className="tab-bar"><div className="thread-tabs"><button className="active" type="button">对话</button></div>
      <div className="notification-tab-tools"><span className="connection-state claude"><span />{agentStatusLabel[agent.status]}</span></div></div>
    {error && <div className="native-agent-feedback" role="alert">{error}<button type="button" onClick={() => refreshRef.current()}>重试</button></div>}
    {!history ? <p className="native-agent-feedback" role="status">正在加载子 Agent…</p>
      : history.items.length === 0 ? <p className="native-agent-feedback">尚无执行记录。{running ? '记录会自动更新。' : ''}</p>
      : <ConversationView threadId={undefined} provider="claude" items={items} turns={turns} cwd={parent.cwd}
        approvals={[]} workspace={null} workspaces={[]} workspaceChanging={false} initialScrollTop={null}
        scrollToLatestRequest={0} hasOlderTurns={false} loadingOlderTurns={false} onAnswerApproval={async () => {}}
        onLoadOlderTurns={() => {}} onScrollPosition={() => {}} onWorkspaceChange={() => {}} onChooseWorkspace={() => {}}
        rawMode={raw} working={running} workingTurnId={workingTurnId} workingStartedAt={null} onRawModeToggle={() => setRaw(!raw)} />}
    <div className="input-column native-agent-controls">
      {pendingApprovals > 0 && <div role="status">主会话有 {pendingApprovals} 项待处理请求。<button type="button" onClick={onBack}>返回处理</button></div>}
      {stopError && <p role="alert">{stopError}</p>}
      {confirm ? <div role="dialog" aria-label="停止子 Agent" className="native-agent-confirm">
        <span>停止「{agent.title}」？其他 Agent 会继续执行。</span>
        <button type="button" className="header-action native-agent-action" onClick={() => setConfirm(false)}>取消</button>
        <button type="button" className="header-action native-agent-action" onClick={() => void stop()}>确认停止</button>
      </div> : <div className="native-agent-footer"><span>{agent.summary || '在这里查看子 Agent 的执行过程。'}</span>
        {running && <button type="button" className="header-action native-agent-action" disabled={stopping} onClick={() => setConfirm(true)}>
          <CircleStop size={14} />{stopping ? '等待停止…' : '停止此 Agent'}</button>}
      </div>}
    </div>
  </div>
}
