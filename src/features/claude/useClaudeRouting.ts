import { isClaudeSessionWorking } from '../../core/claude/types'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { UserInput, Workspace } from '../../core/domain/codex'
import { runtime } from '../../core/runtime/bridge'
import { completeRouteFeedback, pendingRouteKey, readRouteRecord, recordRouteFeedback, relatedWorkspaceInput, routeWorkspace, updateRouteRecord, type RouteRecord } from '../../core/workspace-router/service'
import type { useClaudeHarness } from './useClaudeHarness'

export function useClaudeRouting(claude: ReturnType<typeof useClaudeHarness>, workspaces: Workspace[], selectedId: string | null, archived: boolean) {
  const latest = useRef({ claude, workspaces, archived }); latest.current = { claude, workspaces, archived }
  const [automatic, setAutomatic] = useState<Record<string, boolean>>({})
  const [records, setRecords] = useState<Record<string, RouteRecord>>({})
  const [routing, setRouting] = useState<Record<string, boolean>>({})
  const submitting = useRef(new Set<string>())
  const pendingRevisions = useRef<Record<string, number>>({})
  const setPending = useCallback(async (id: string, pending: boolean) => {
    await runtime.setAppState(pendingRouteKey(id), String(pending))
    pendingRevisions.current[id] = (pendingRevisions.current[id] ?? 0) + 1
    setAutomatic(current => ({ ...current, [id]: pending }))
  }, [])
  useEffect(() => {
    if (!selectedId?.startsWith('claude:')) return
    let disposed = false
    const revision = pendingRevisions.current[selectedId] ?? 0
    void Promise.all([runtime.getAppState(pendingRouteKey(selectedId)), readRouteRecord(selectedId)]).then(([pending, record]) => {
      if (disposed) return
      if ((pendingRevisions.current[selectedId] ?? 0) === revision) setAutomatic(current => ({ ...current, [selectedId]: pending === 'true' }))
      if (record) setRecords(current => ({ ...current, [selectedId]: record }))
    }).catch(error => latest.current.claude.notify('无法读取 Claude 路由记录', 'error', error))
    return () => { disposed = true }
  }, [selectedId])
  const send = useCallback(async (id: string, input: UserInput[], mode: 'interject' | 'queue') => {
    if (submitting.current.has(id)) throw new Error('消息正在发送，请稍候')
    if (latest.current.archived) throw new Error('归档会话不能发送消息')
    submitting.current.add(id)
    try {
      const source = latest.current.claude.sessions.find(session => session.id === id)
      if (!source || source.archived) throw new Error('来源会话已不可用')
      let record = await readRouteRecord(id)
      const pending = !source.harnessRelay && !source.providerSessionId && await runtime.getAppState(pendingRouteKey(id)) === 'true'
      if (pending) {
        setRouting(current => ({ ...current, [id]: true }))
        record = await routeWorkspace(id, source.cwd, input, latest.current.workspaces)
        if (latest.current.archived || !latest.current.claude.sessions.some(session => session.id === id && !session.archived)) throw new Error('路由已取消，来源会话已不可用')
        const primary = record.choice?.primary
        const candidate = latest.current.workspaces.find(workspace => workspace.root === primary)
        if (primary && !candidate) throw new Error('目标工作区已移除，请重新选择')
        const cwd = candidate?.checkoutRoot ?? await runtime.routerGeneralDirectory()
        await latest.current.claude.setSessionCwd(id, cwd, true)
        await setPending(id, false)
        setRecords(current => ({ ...current, [id]: record! }))
      }
      const outgoing = record?.status === 'selected' && record.choice ? [...input, ...relatedWorkspaceInput(record.choice, record.candidates)] : input
      const accepted = await latest.current.claude.sendMessage(id, outgoing, mode)
      if (accepted && record) {
        try {
          const saved = record.status === 'selected'
            ? await updateRouteRecord(record.id, value => ({ ...value, status: 'started', sourceTurnId: accepted.turnId, sourceMessageId: accepted.providerMessageId ?? null }))
            : await completeRouteFeedback(record, accepted.providerMessageId ?? accepted.turnId)
          setRecords(current => ({ ...current, [id]: saved }))
        } catch (error) { latest.current.claude.notify('消息已发送，但路由记录保存失败', 'warning', error) }
      }
      return accepted
    } finally { submitting.current.delete(id); setRouting(current => ({ ...current, [id]: false })) }
  }, [setPending])
  const changeWorkspace = useCallback(async (id: string, root: string) => {
    if (submitting.current.has(id)) throw new Error('请等待当前发送完成后再切换工作区')
    const source = latest.current.claude.sessions.find(session => session.id === id)
    if (root === '' && source && !source.providerSessionId && !source.harnessRelay) { await setPending(id, true); return }
    await latest.current.claude.changeSessionWorkspace(id, root)
    await setPending(id, false)
  }, [setPending])
  const feedback = useCallback(async (id: string, accurate: boolean, actual: string | null = null) => {
    const record = await readRouteRecord(id)
    if (!record) throw new Error('路由记录不存在')
    const saved = await recordRouteFeedback(record, accurate ? 'accurate' : 'inaccurate', actual)
    setRecords(current => ({ ...current, [id]: saved }))
  }, [])
  const correct = useCallback(async (id: string, actual: string | null) => {
    if (latest.current.archived || submitting.current.has(id) || latest.current.claude.activeTurnIds?.[id] || isClaudeSessionWorking(latest.current.claude.sessionActivities?.[id])) throw new Error('请等待当前会话空闲后再切换工作区')
    const cwd = actual === null ? await runtime.routerGeneralDirectory() : latest.current.workspaces.find(workspace => workspace.root === actual)?.checkoutRoot
    if (!cwd) throw new Error('目标工作区已移除')
    await feedback(id, false, actual)
    await latest.current.claude.setSessionCwd(id, cwd)
  }, [feedback])
  return { automatic, records, routing, setPending, send, changeWorkspace, feedback, correct }
}
