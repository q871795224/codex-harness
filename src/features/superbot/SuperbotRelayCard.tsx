import { useEffect, useState } from 'react'
import { runtime } from '../../core/runtime/bridge'
import type { AsyncWaitTask } from '../../core/async-waits/types'
import type { SuperbotRelayWorker, SuperbotSession } from '../../core/superbot/types'
import { MarkdownLink } from '../markdown/MarkdownLink'
import './SuperbotRelayCard.css'

const sessionLink = (id: string) => `codex-harness://session?thread=${encodeURIComponent(id)}`

export function RelayWorkerCards({ parent, tasks, sessions, refresh }: {
  parent: string; tasks: AsyncWaitTask[]; sessions: SuperbotSession[]; refresh: () => Promise<unknown>
}) {
  const visible = tasks.filter(task => task.threadId === parent)
  const paused = visible.filter(task => task.status === 'paused').map(task => task.id + ':' + task.revision).join(',')
  useEffect(() => { if (paused) void refresh().catch(() => {}) }, [paused, refresh])
  return visible.map(task => {
    if (task.target?.type !== 'session') return null
    const id = task.target.threadId
    const session = sessions.find(s => s.harnessRelayParent === parent && 'superbot:' + s.id === id)
    const worker = session?.harnessRelayWorker
    if (!worker || !session) return task.status === 'paused'
      ? <p key={task.id}>{task.title} · {task.summary} <MarkdownLink href={sessionLink(id)}>查看子会话</MarkdownLink></p> : null
    if (task.status === 'ready' && !worker.successorThreadId) return null
    return <SuperbotRelayCard key={task.id + worker.taskId} threadId={id} parent={parent} title={task.title}
      worker={worker} disabled={session.read_only || session.status === 'archived'} onChanged={async () => { await refresh() }} />
  })
}

export function SuperbotRelayCard({ threadId, worker, disabled, onChanged, parent, title }: {
  parent?: string | null; title?: string
  threadId: string; worker: SuperbotRelayWorker; disabled: boolean; onChanged: () => Promise<void>
}) {
  const [message, setMessage] = useState('')
  const [reply, setReply] = useState<string>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const blocked = worker.outcome && worker.outcome !== 'reportable'
  if (!blocked && !worker.actionPending && !worker.successorThreadId) return null
  const act = async (action: Parameters<typeof runtime.relaySuperbotAction>[2]) => {
    if (pending || disabled || (worker.actionPending && !(action === 'recheck' && worker.canRecheck))) return
    setPending(true); setError('')
    try {
      const result = await runtime.relaySuperbotAction(threadId, worker.taskId, action, action === 'continue' ? message : undefined)
      if (action === 'preview') { setReply(result.reply); return }
      setMessage('')
      const target = action === 'codex' ? result?.successorThreadId
        : action === 'repair' || action === 'forward' ? parent : null
      if (target && !(title && target === parent)) await runtime.openSessionLink(sessionLink(target))
      await onChanged()
    } catch (cause) { setError(String(cause)); await onChanged().catch(() => {}) }
    finally { setPending(false) }
  }
  const busy = pending || disabled || worker.actionPending
  return <section className="async-wait-panel relay-worker-card" aria-label="SuperBot 子会话处置">
    {title && <div className="relay-worker-title"><MarkdownLink href={sessionLink(threadId)}>{title}</MarkdownLink></div>}
    {worker.successorThreadId ? <p>已由 Codex 接手。<MarkdownLink href={sessionLink(worker.successorThreadId)}>打开接手会话</MarkdownLink></p> : <>
      <strong>{worker.label ?? 'SuperBot 执行状态待核对'}</strong>
      <p>{worker.repairRequested ? '已向路由会话发送完善能力的请求。原任务仍暂停，验证后可补充并继续。' : '原任务已暂停。选择回传后，Harness 会等同批任务结束再一起汇报。'}</p>
      {worker.actionPending ? <><p role="status">上次操作结果待核对，请先查看会话；不会自动重发。</p>
        {worker.canRecheck && <button type="button" disabled={pending || disabled} onClick={() => void act('recheck')}>我已核对，重新检查结果</button>}
      </> : <>
        {title && <details className="relay-worker-preview" onToggle={e => {
          if (e.currentTarget.open && reply === undefined) void act('preview')
        }}>
          <summary>查看 SuperBot 当前回复</summary>
          <p>{reply ?? (pending ? '正在读取…' : '未读取到回复，请查看子会话。')}</p>
        </details>}
        <div className="async-wait-actions">
          <button type="button" disabled={busy} onClick={() => void act('codex')}>转 Codex 继续处理</button>
          {worker.outcome === 'capabilityBlocked' && !worker.repairRequested &&
            <button type="button" disabled={busy} onClick={() => void act('repair')}>完善 SuperBot 能力</button>}
          <button type="button" disabled={busy} onClick={() => void act('forward')}>直接回传当前结果</button>
        </div>
        <details open={!title}><summary>补充信息或重新检查</summary>
        <textarea className="superbot-relay-message" aria-label="给 SuperBot 的补充信息" value={message} disabled={busy} onChange={e => setMessage(e.target.value)} />
        <div className="async-wait-actions">
          <button type="button" disabled={busy || !message.trim()} onClick={() => void act('continue')}>补充并继续 SuperBot</button>
          <button type="button" disabled={busy} onClick={() => void act('recheck')}>重新检查结果</button>
        </div>
        </details>
      </>}
    </>}
    {error && <p role="alert">{error}</p>}
  </section>
}
