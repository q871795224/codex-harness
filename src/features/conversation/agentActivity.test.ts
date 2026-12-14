import { describe, expect, it } from 'vitest'
import { collectNativeAgentActivities, subAgentParentId } from './agentActivity'
import type { Thread } from '../../core/domain/codex'

describe('native agent activity', () => {
  it('keeps the latest state while retaining the original task', () => {
    const activities = collectNativeAgentActivities([
      { turnId: 'turn-1', item: { id: 'spawn', type: 'collabAgentToolCall', tool: 'spawnAgent', status: 'completed', prompt: '检查测试', receiverThreadIds: ['child-1'], agentsStates: { 'child-1': { status: 'running' } } } },
      { turnId: 'turn-1', item: { id: 'wait', type: 'collabAgentToolCall', tool: 'wait', status: 'completed', receiverThreadIds: ['child-1'], agentsStates: { 'child-1': { status: 'completed', message: '测试通过' } } } },
    ], { 'child-1': 2 })

    expect(activities).toEqual([{
      threadId: 'child-1', tool: 'wait', status: 'completed', task: '检查测试', message: '测试通过', approvalCount: 2,
    }])
  })

  it('combines native lifecycle events and the legacy spawn by child thread ID', () => {
    const child = { type: 'subAgentActivity', agentThreadId: 'child-1', agentPath: 'root/reviewer' }
    const activities = collectNativeAgentActivities([
      { turnId: 'turn-1', item: { ...child, kind: 'started', model: 'gpt-6.2-sol', reasoningEffort: 'medium' } },
      { turnId: 'turn-1', item: { type: 'collabAgentToolCall', tool: 'spawnAgent', prompt: '检查测试', receiverThreadIds: ['child-1'] } },
      { turnId: 'turn-1', item: { ...child, kind: 'interrupted' } },
      { turnId: 'turn-1', item: { ...child, kind: 'interacted' } },
    ], {})
    expect(activities).toMatchObject([{
      threadId: 'child-1', agentPath: 'root/reviewer', task: '检查测试', status: 'interrupted', model: 'gpt-6.2-sol', effort: 'medium',
    }])
    expect(subAgentParentId({ source: { subAgent: { thread_spawn: { parent_thread_id: 'parent' } } } } as Thread)).toBe('parent')
    expect(subAgentParentId({ source: { subAgent: 'review' } } as Thread)).toBeUndefined()
  })
})
