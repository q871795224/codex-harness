import type { Thread, ThreadItemEntry } from '../../core/domain/codex'

export interface NativeAgentActivity {
  threadId: string
  tool: string
  status: string
  task: string
  message: string
  approvalCount: number
  agentPath?: string
  model?: string
  effort?: string
}

const activityStatuses: Record<string, string | undefined> = {
  started: 'running',
  completed: 'completed',
  interrupted: 'interrupted',
}

export function subAgentParentId(thread: Thread | null): string | undefined {
  const source = thread?.source
  if (!source || typeof source !== 'object' || !('subAgent' in source) || typeof source.subAgent !== 'object') return
  return source.subAgent.thread_spawn?.parent_thread_id
}

export function collectNativeAgentActivities(
  items: ThreadItemEntry[],
  approvalCounts: Readonly<Record<string, number>>,
): NativeAgentActivity[] {
  const activities = new Map<string, NativeAgentActivity>()
  for (const { item } of items) {
    const native = item.type === 'subAgentActivity'
    const threadIds = native ? [item.agentThreadId] : item.type === 'collabAgentToolCall' ? item.receiverThreadIds ?? [] : []
    for (const threadId of threadIds) {
      if (typeof threadId !== 'string' || !threadId) continue
      const previous = activities.get(threadId)
      const state = item.agentsStates?.[threadId]
      const task = typeof item.prompt === 'string' ? item.prompt.trim() : ''
      activities.set(threadId, {
        ...previous, threadId,
        tool: typeof item.tool === 'string' ? item.tool : previous?.tool ?? '',
        status: (native ? activityStatuses[item.kind ?? ''] : state?.status ?? (previous?.agentPath ? undefined : item.status)) ?? previous?.status ?? '',
        task: task || previous?.task || '',
        message: state?.message?.trim() || previous?.message || '',
        approvalCount: approvalCounts[threadId] ?? 0,
        ...(native && item.agentPath ? { agentPath: item.agentPath } : {}),
        ...(item.model ? { model: item.model } : {}),
        ...(item.reasoningEffort ? { effort: item.reasoningEffort } : {}),
      })
    }
  }
  return [...activities.values()]
}
