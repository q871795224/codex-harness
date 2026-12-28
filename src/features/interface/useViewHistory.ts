import { useCallback, useEffect, useRef, useState } from 'react'
import type { InterfaceMode } from './useInterfaceMode'

export const VIEW_HISTORY_KEY = 'interfaceConversations.v1'
type History = Partial<Record<InterfaceMode, string>>
interface Storage {
  getAppState(key: string): Promise<string | null>
  setAppState(key: string, value: string): Promise<unknown>
}

export function useViewHistory(storage: Storage, onError: (error: unknown) => void) {
  const [history, setHistory] = useState<History>({})
  const current = useRef<History>({})
  const changed = useRef(new Set<InterfaceMode>())
  const ready = useRef(false)
  const writes = useRef<Promise<unknown>>(Promise.resolve())
  const report = useRef(onError)
  report.current = onError
  useEffect(() => {
    let disposed = false
    void storage.getAppState(VIEW_HISTORY_KEY).then((raw) => {
      if (disposed) return
      const saved = raw ? JSON.parse(raw) as History | null : null
      const next = { ...current.current }
      for (const view of ['conversation', 'team'] as const) {
        if (!changed.current.has(view) && typeof saved?.[view] === 'string') next[view] = saved[view]
      }
      current.current = next
      setHistory(next)
    }).catch((error) => { if (!disposed) report.current(error) }).finally(() => {
      if (disposed) return
      ready.current = true
      if (changed.current.size) {
        writes.current = storage.setAppState(VIEW_HISTORY_KEY, JSON.stringify(current.current))
          .catch((error) => report.current(error))
      }
    })
    return () => { disposed = true }
  }, [storage])
  const remember = useCallback((view: InterfaceMode, id: string) => {
    if (current.current[view] === id) return
    changed.current.add(view)
    const next = { ...current.current, [view]: id }
    current.current = next
    setHistory(next)
    if (ready.current) {
      writes.current = writes.current.catch(() => undefined)
        .then(() => storage.setAppState(VIEW_HISTORY_KEY, JSON.stringify(next)))
        .catch((error) => report.current(error))
    }
  }, [storage])
  return { history, remember }
}

// A saved selection wins over sidebar ordering, which may be manual or pinned.
export function viewConversation<T extends { id: string; recencyAt?: number | null; updatedAt?: number }>(
  candidates: readonly T[], remembered?: string,
) {
  return candidates.find((t) => t.id === remembered) ?? candidates.reduce<T | undefined>((latest, t) =>
    !latest || (t.recencyAt ?? t.updatedAt ?? 0) > (latest.recencyAt ?? latest.updatedAt ?? 0) ? t : latest,
  undefined)
}
