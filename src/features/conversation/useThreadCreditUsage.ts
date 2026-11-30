import { useEffect, useRef, useState } from 'react'
import type { ThreadCreditUsage, ThreadCreditUsageStatus } from '../../core/domain/codex'
import { runtime } from '../../core/runtime/bridge'

const REFRESH_MS = 15_000
const IDLE_READS = 3

interface CostState {
  threadId: string | null
  usage: ThreadCreditUsage | null
  status: ThreadCreditUsageStatus
  updatedAt: number | null
}

interface CostQuery {
  threadId: string | null
  enabled: boolean
  working: boolean
  turnId: string | null
  completedAt: number | null
}

export function useThreadCreditUsage({ threadId, enabled, working, turnId, completedAt }: CostQuery) {
  const [state, setState] = useState<CostState>({ threadId: null, usage: null, status: 'loading', updatedAt: null })
  // A turn transition can happen while a read is in flight. Wait for that read
  // before querying the same thread again, and discard the older generation.
  const inFlight = useRef(new Map<string, Promise<ThreadCreditUsage | null>>())

  useEffect(() => {
    if (!enabled || !threadId) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let reads = 0
    const log = (attemptId: string, event: string, status: string) => {
      void runtime.recordClientDiagnostic({ level: 'info', area: 'codex-cost', event, threadId, attemptId, status,
        context: { turnId, working } }).catch(() => undefined)
    }
    const refresh = async () => {
      const previous = inFlight.current.get(threadId)
      if (previous) await previous.catch(() => undefined)
      if (disposed) return
      setState(current => ({ threadId, usage: current.threadId === threadId ? current.usage : null, status: 'loading',
        updatedAt: current.threadId === threadId ? current.updatedAt : null }))
      const attemptId = crypto.randomUUID()
      const trigger = reads === 0 ? 'selection_or_turn_changed' : working ? 'running_poll' : 'settle_retry'
      const request = runtime.readThreadCreditUsage(threadId, { attemptId, trigger })
      inFlight.current.set(threadId, request)
      try {
        const usage = await request
        const status = usage?.nativeUsdMicros != null || usage?.usdMicros != null ? 'ready' : 'unavailable'
        log(attemptId, disposed ? 'refresh.discarded' : 'refresh.applied', status)
        if (!disposed) setState({ threadId, usage, status, updatedAt: Date.now() })
      } catch {
        log(attemptId, disposed ? 'refresh.discarded' : 'refresh.applied', 'error')
        if (!disposed) setState(current => ({ ...current, status: 'error' }))
      } finally {
        if (inFlight.current.get(threadId) === request) inFlight.current.delete(threadId)
        reads += 1
        // Keep idle retries bounded, including zero/success responses: the
        // provider's billing ledger can lag behind turn/completed.
        if (!disposed && (working || reads < IDLE_READS)) timer = setTimeout(() => { void refresh() }, REFRESH_MS)
      }
    }
    void refresh()
    return () => { disposed = true; clearTimeout(timer) }
  }, [enabled, threadId, working, turnId, completedAt])

  if (!enabled || !threadId) return { usage: null, status: undefined, updatedAt: null }
  return state.threadId === threadId ? state : { usage: null, status: 'loading' as const, updatedAt: null }
}
