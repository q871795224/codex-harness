import { useState } from 'react'
import { runtime } from '../../core/runtime/bridge'
import type { SuperbotRelayWorker } from '../../core/superbot/types'
import { MarkdownLink } from '../markdown/MarkdownLink'
import './SuperbotRelayCard.css'

/** The user resolves blocked execution; the routing parent is never prompted. */
export function SuperbotRelayCard({ threadId, worker, disabled, onChanged }: {
  threadId: string; worker: SuperbotRelayWorker; disabled: boolean; onChanged: () => Promise<void>
}) {
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const blocked = worker.outcome && worker.outcome !== 'reportable'
  if (!blocked && !worker.actionPending && !worker.successorThreadId) return null
  const act = async (action: 'continue' | 'codex' | 'recheck') => {
    if (pending || disabled || (worker.actionPending && !(action === 'recheck' && worker.canRecheck))) return
    setPending(true); setError('')
    try {
      await runtime.relaySuperbotAction(threadId, worker.taskId, action, action === 'continue' ? message : undefined)
      setMessage('')
      await onChanged()
    } catch (cause) { setError(String(cause)); await onChanged().catch(() => {}) }
    finally { setPending(false) }
  }
  const busy = pending || disabled || worker.actionPending
  return <section className="async-wait-panel" aria-label="SuperBot 子会话处置">
    {worker.successorThreadId ? <p>已由 Codex 接手。<MarkdownLink href={`codex-harness://session?thread=${encodeURIComponent(worker.successorThreadId)}`}>打开接手会话</MarkdownLink></p> : <>
      <strong>{worker.label ?? 'SuperBot 执行状态待核对'}</strong>
      <p>结果尚未回传给路由会话。你可以补充信息后继续，或让 Codex 接手。</p>
      {worker.actionPending ? <><p role="status">上次操作结果待核对，请先查看会话；不会自动重发。</p>
        {worker.canRecheck && <button type="button" disabled={pending || disabled} onClick={() => void act('recheck')}>我已核对，重新检查结果</button>}
      </> : <>
        <textarea className="superbot-relay-message" aria-label="给 SuperBot 的补充信息" value={message} disabled={busy} onChange={e => setMessage(e.target.value)} />
        <div className="async-wait-actions">
          <button type="button" disabled={busy || !message.trim()} onClick={() => void act('continue')}>补充并继续 SuperBot</button>
          <button type="button" disabled={busy} onClick={() => void act('recheck')}>重新检查结果</button>
          <button type="button" disabled={busy} onClick={() => void act('codex')}>转 Codex 接手</button>
        </div>
      </>}
    </>}
    {error && <p role="alert">{error}</p>}
  </section>
}
