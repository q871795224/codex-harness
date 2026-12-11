import type { JsonObject, ThreadItem, ThreadItemEntry, TurnPlanStep } from '../domain/codex'

const planTools = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList'])
export function claudeToolItem(id: string, tool: string, input: unknown, status: string): ThreadItem {
  const record = object(input)
  const native = planTools.has(tool) || tool === 'Agent' || tool === 'Task' ? { claudeInput: record } : {}
  if (tool === 'Bash' && typeof record.command === 'string') return { id, type: 'commandExecution', command: record.command, status }
  if ((tool === 'Edit' || tool === 'Write') && typeof record.file_path === 'string') {
    return { id, type: 'fileChange', tool, status, changes: [{ path: record.file_path, kind: tool.toLowerCase() }] }
  }
  return { id, type: 'dynamicToolCall', tool, status, arguments: record, prompt: Object.keys(record).join(', ') || null, ...native }
}
export function claudeToolCompletion(item: ThreadItem, isError: boolean, result: unknown, content: unknown): ThreadItem {
  const contentItems = typeof content === 'string' ? [{ type: 'text', text: content }]
    : Array.isArray(content) ? content.map(value => {
      const block = object(value)
      return block.type === 'text' && typeof block.text === 'string' ? { type: 'text', text: block.text }
        : { type: 'text', text: '[非文字工具输出]' }
    }) : undefined
  return { ...item, status: isError ? 'failed' : 'completed', claudeApplied: !isError,
    ...(planTools.has(item.tool ?? '') ? { claudeResult: result } : {}),
    ...(contentItems ? { contentItems } : {}),
    ...(item.type === 'commandExecution' && contentItems ? { aggregatedOutput: contentItems.map(block => block.text).join('\n') } : {}),
  }
}
export function object(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {}
}

/** Replay successful native mutations in transcript order; task IDs are SDK IDs, never invented. */
export function claudePlan(items: ThreadItemEntry[]): TurnPlanStep[] {
  return [...items.reduce((tasks, { item }) => applyPlanItem(tasks, item), new Map<string, TurnPlanStep>()).values()]
}

/** One pass keeps every turn's plan at its historical state while later turns continue it. */
export function claudePlansByTurn(items: ThreadItemEntry[]): Map<string, TurnPlanStep[]> {
  const plans = new Map<string, TurnPlanStep[]>()
  let tasks = new Map<string, TurnPlanStep>()
  for (const { turnId, item } of items) {
    tasks = applyPlanItem(tasks, item)
    plans.set(turnId, [...tasks.values()])
  }
  return plans
}
function applyPlanItem(tasks: Map<string, TurnPlanStep>, item: ThreadItem): Map<string, TurnPlanStep> {
  if (item.status !== 'completed' || item.claudeApplied !== true) return tasks
  const input = object(item.claudeInput)
  const output = object(item.claudeResult)
  if (output.success === false) return tasks
  if (item.tool === 'TodoWrite' && Array.isArray(input.todos)) {
    tasks = new Map(input.todos.flatMap((value, index) => {
      const todo = object(value)
      const step = planStep(todo.content, todo.status)
      return step ? [[String(index), step] as const] : []
    }))
  } else if (item.tool === 'TaskCreate') {
    const task = object(output.task)
    const step = planStep(task.subject ?? input.subject, task.status ?? 'pending')
    if (typeof task.id === 'string' && step) tasks.set(task.id, step)
  } else if (item.tool === 'TaskUpdate' && typeof input.taskId === 'string') {
    if (input.status === 'deleted') tasks.delete(input.taskId)
    else {
      const old = tasks.get(input.taskId)
      const step = planStep(input.subject ?? old?.step, input.status ?? old?.status)
      if (step) tasks.set(input.taskId, step)
    }
  } else if (item.tool === 'TaskList' && Array.isArray(output.tasks)) {
    tasks = new Map(output.tasks.flatMap(value => {
      const task = object(value)
      const step = planStep(task.subject, task.status)
      return typeof task.id === 'string' && step ? [[task.id, step] as const] : []
    }))
  }
  return tasks
}
function planStep(text: unknown, status: unknown): TurnPlanStep | null {
  if (typeof text !== 'string' || !text.trim()) return null
  return { step: text, status: status === 'completed' ? 'completed' : status === 'in_progress' || status === 'inProgress' ? 'inProgress' : 'pending' }
}
