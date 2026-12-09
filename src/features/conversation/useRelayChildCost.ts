import { useEffect, useState } from 'react'
import type { Thread } from '../../core/domain/codex'
import { runtime } from '../../core/runtime/bridge'

export interface RelayChildCost {
  count: number
  priced: number
  estimated: number
  usd: number
  stale?: number
  unavailable?: boolean
}

interface RelayCostSnapshot {
  threadId: string
  parentCostUsd: number | null
  childCost: RelayChildCost | null
}

export function useRelayChildCost(
  thread: Thread | null,
  threads: Thread[],
  workingThreadIds: Record<string, boolean>,
  enabled: boolean,
  latestTurnCompletedAt: number | null,
) {
  const threadId = enabled && thread?.harnessRelay ? thread.id : null
  const cwd = thread?.cwd
  const [snapshot, setSnapshot] = useState<RelayCostSnapshot | null>(null)
  const visibleChildren = threadId ? threads.filter(child => child.harnessRelayParent === threadId) : []
  // Navigation metadata is only a refresh signal. The registry also covers
  // archived children and children missing from the loaded session catalog.
  const childActivityKey = JSON.stringify(visibleChildren.map(child => [
    child.id, child.updatedAt, workingThreadIds[child.id] === true,
  ].join(':')).sort())
  const working = Boolean(threadId && (workingThreadIds[threadId]
    || visibleChildren.some(child => workingThreadIds[child.id])))

  useEffect(() => {
    if (!threadId) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let reads = 0

    const readChildren = async (): Promise<RelayChildCost> => {
      const ids = await runtime.relayChildIds(threadId)
      const result: RelayChildCost = { count: ids.length, priced: 0, estimated: 0, usd: 0, stale: 0 }
      for (let offset = 0; offset < ids.length && !disposed; offset += 4) {
        const amounts = await Promise.allSettled(
          ids.slice(offset, offset + 4).map(id => id.startsWith('superbot:') ? Promise.resolve(null) : runtime.readThreadCost(id)),
        )
        for (const amount of amounts) {
          if (amount.status !== 'fulfilled') continue
          const cost = amount.value
          if (!cost) continue
          result.priced += 1
          result.usd += cost.usdMicros / 1_000_000
          if (cost.estimated) result.estimated += 1
          if (cost.stale) result.stale = (result.stale ?? 0) + 1
        }
      }
      return result
    }

    const refresh = async () => {
      const [childCost, parentCostUsd] = await Promise.all([
        readChildren().catch(() => null),
        threadId.startsWith('claude:')
          ? runtime.readClaudeSessionStatus(threadId, cwd).then(status => status.costUsd).catch(() => null)
          : Promise.resolve(null),
      ])
      if (disposed) return
      setSnapshot(previous => ({ threadId, parentCostUsd,
        childCost: childCost ?? { ...(previous?.threadId === threadId && previous.childCost
          ? previous.childCost : { count: 0, priced: 0, estimated: 0, usd: 0 }), unavailable: true },
      }))
      reads += 1
      // Billing may lag a completed turn. Recheck briefly after activity settles.
      if (working || reads < 3) timer = setTimeout(() => { void refresh() }, 15_000)
    }
    void refresh()
    return () => { disposed = true; clearTimeout(timer) }
  }, [threadId, cwd, childActivityKey, working, latestTurnCompletedAt])

  return snapshot?.threadId === threadId ? snapshot : null
}
