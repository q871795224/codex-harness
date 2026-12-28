import './AsyncWaitApproval.css'
import React, { useEffect, useId, useState } from 'react'
import { Clock3 } from 'lucide-react'
import { runtime } from '../runtime/bridge'
import type { AsyncWaitTask } from './types'

export function AsyncWaitApproval({ task, onChanged }: { task: AsyncWaitTask; onChanged: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const review = async (approve: boolean) => {
    setError('')
    setBusy(true)
    try { await runtime.reviewAsyncWait(task.id, task.revision, approve); onChanged() }
    catch (cause) { setError(String(cause)) }
    finally { setBusy(false) }
  }
  return <section className="approval-card async-wait-approval" aria-label="确认自定义异步任务">
    <div className="approval-icon"><Clock3 size={15} aria-hidden="true" /></div>
    <div className="approval-content async-wait-approval-content">
      <div className="async-wait-approval-head">
        <div className="async-wait-approval-title">
          <h3>{task.title}</h3>
          <p>每 5 分钟检查 · 触发后唤醒会话</p>
        </div>
        <div className="approval-actions async-wait-approval-actions">
          <button type="button" className="async-wait-approval-toggle" aria-expanded={expanded} aria-controls={detailsId}
            onClick={() => setExpanded(!expanded)}>{expanded ? '收起详情' : '执行详情'}</button>
          <button type="button" className="deny" disabled={busy} onClick={() => void review(false)}>拒绝</button>
          <button type="button" className="approve" disabled={busy} onClick={() => void review(true)}>同意创建</button>
        </div>
      </div>
      <div id={detailsId} className="async-wait-approval-details" hidden={!expanded}>
        <p><strong>等待条件</strong> {task.condition || '见检查脚本'}</p>
        <p><strong>触发后</strong> {task.continuation}</p>
        <p><strong>期限</strong> 批准后 7 天</p>
        <p><strong>工作目录</strong> {task.cwd}</p>
        <p>批准后，Python 脚本以你的用户权限运行。</p>
        <code className="async-wait-approval-script">{task.checkerSource}</code>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  </section>
}

/** Visible in the source conversation, even while its Agent is still working. */
export function AsyncWaitApprovals({ threadId }: { threadId: string }) {
  const [tasks, setTasks] = useState<AsyncWaitTask[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    if (!runtime.listenAsyncWaits) return
    let disposed = false, sequence = 0
    let stop: (() => void) | undefined
    const refresh = async () => {
      const version = ++sequence
      try {
        const state = await runtime.listAsyncWaits()
        if (!disposed && version === sequence) { setTasks(state.data); setError('') }
      } catch (cause) { if (!disposed) setError(String(cause)) }
    }
    void runtime.listenAsyncWaits(() => void refresh()).then(unlisten => { if (disposed) unlisten(); else { stop = unlisten; void refresh() } }).catch(cause => { if (!disposed) setError(String(cause)) })
    return () => { disposed = true; stop?.() }
  }, [])
  return <>{error && <p role="alert">无法读取自定义任务确认：{error}</p>}{tasks.filter(t => t.threadId === threadId && t.status === 'awaitingApproval').map(task => <AsyncWaitApproval key={task.id} task={task} onChanged={() => { /* native changed event refreshes snapshot */ }} />)}</>
}
