import { useCallback, useEffect, useRef, useState } from 'react'
import type { Thread, ThreadItemEntry } from '../../core/domain/codex'
import type { ClaudeNativeAgent } from '../../core/claude/types'
import { runtime } from '../../core/runtime/bridge'

/** Only the selected parent's metadata is observed; selecting an agent never resumes a query. */
export function useNativeAgents(thread: Thread | null, working: boolean, items: ThreadItemEntry[] = []) {
  const sessionId = thread?.provider === 'claude' ? thread.id : null
  const cwd = thread?.cwd ?? ''
  const providerSessionId = thread?.sessionId
  const [snapshot, setSnapshot] = useState<{ sessionId: string; agents: ClaudeNativeAgent[] }>({ sessionId: '', agents: [] })
  const [selection, setSelection] = useState<{ sessionId: string; id: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const refreshRef = useRef<() => void>(() => {})
  useEffect(() => setSelection(null), [sessionId])
  useEffect(() => {
    setError(null)
    if (!sessionId) return
    let disposed = false
    let loading = false
    let again = false
    const refresh = async () => {
      if (disposed) return
      if (loading) { again = true; return }
      loading = true
      try {
        const result = await runtime.listClaudeAgents(sessionId, cwd, providerSessionId)
        if (!disposed) { setSnapshot({ sessionId, agents: result.agents }); setError(null) }
      } catch (error) {
        if (!disposed) setError(error instanceof Error ? error.message : String(error))
      } finally {
        loading = false
        if (again) { again = false; void refresh() }
      }
    }
    refreshRef.current = () => { void refresh() }
    void refresh()
    const timer = working ? window.setInterval(() => void refresh(), 2000) : undefined
    const unsubscribe = runtime.listenClaudeEvents(event => {
      if (event.params?.sessionId === sessionId && ['agent/updated', 'session/started'].includes(event.method)) void refresh()
    })
    const unsubscribeTransport = runtime.listenClaudeTransport(event => { if (event.kind === 'connected') void refresh() })
    return () => { disposed = true; window.clearInterval(timer); void unsubscribe.then(fn => fn()); void unsubscribeTransport.then(fn => fn()) }
  }, [sessionId, cwd, providerSessionId, working])
  const agents = (snapshot.sessionId === sessionId ? snapshot.agents : []).map(agent => {
    const item = items.find(entry => entry.item.id === agent.toolUseId)?.item
    const input = item?.claudeInput as { description?: string } | undefined
    return agent.status === 'unknown' && input?.description ? { ...agent, title: input.description } : agent
  })
  const selected = selection?.sessionId === sessionId ? agents.find(a => a.id === selection.id) ?? null : null
  const open = useCallback((id: string) => { if (sessionId) setSelection({ sessionId, id }) }, [sessionId])
  const close = useCallback(() => setSelection(null), [])
  return { agents, selected, open, close, error, refresh: () => refreshRef.current() }
}
