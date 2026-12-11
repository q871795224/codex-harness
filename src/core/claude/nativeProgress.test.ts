import { expect, it } from 'vitest'
import { claudePlan, claudePlansByTurn, claudeToolItem } from './nativeProgress'
import { reduceClaudeEvent } from './eventReducer'
import { hydrateClaudeHistory } from './history'
import { emptyThreadDetail, type ThreadItem, type ThreadItemEntry } from '../domain/codex'
import type { ClaudeSessionMessage } from './types'
const row = (item: ThreadItem): ThreadItemEntry => ({ turnId: 'turn', item })
const mutation = (tool: string, input: unknown, result?: unknown): ThreadItemEntry => row({
  ...claudeToolItem(tool, tool, input, 'completed'), claudeApplied: true, claudeResult: result,
})
it('only projects acknowledged successful TodoWrite snapshots and supports clearing the list', () => {
  const todos = [{ content: '检查 SDK', status: 'completed' }, { content: '构建', status: 'in_progress' }]
  const pending = row(claudeToolItem('pending', 'TodoWrite', { todos }, 'inProgress'))
  expect(claudePlan([pending])).toEqual([])
  const applied = mutation('TodoWrite', { todos })
  expect(claudePlan([applied, { ...pending, item: { ...pending.item, status: 'failed' } }])).toEqual([
    { step: '检查 SDK', status: 'completed' }, { step: '构建', status: 'inProgress' },
  ])
  expect(claudePlan([applied, mutation('TodoWrite', { todos: [] })])).toEqual([])
  expect(claudePlan([row({ ...pending.item, status: 'completed' })])).toEqual([])
})
it('uses native Task IDs through updates, deletion and TaskList snapshots', () => {
  const entries = [mutation('TaskCreate', { subject: '创建' }, { task: { id: '42', subject: '创建' } }),
    mutation('TaskUpdate', { taskId: '42', status: 'in_progress' })]
  expect(claudePlan(entries)).toEqual([{ step: '创建', status: 'inProgress' }])
  expect(claudePlan([...entries, mutation('TaskUpdate', { taskId: '42', status: 'deleted' })])).toEqual([])
  expect(claudePlan([mutation('TaskCreate', { subject: '无 ID' })])).toEqual([])
  expect(claudePlan([...entries, mutation('TaskList', {}, { tasks: [{ id: '6', subject: '实际列表', status: 'completed' }] })]))
    .toEqual([{ step: '实际列表', status: 'completed' }])
})
it('restores structured task results from history and excludes native child messages from the parent', () => {
  const message = (type: ClaudeSessionMessage['type'], content: unknown, extra = {}): ClaudeSessionMessage => ({
    type, uuid: String(Math.random()), sessionId: 'provider', message: { content }, timestamp: null, parentToolUseId: null, ...extra,
  })
  const history = hydrateClaudeHistory([
    message('user', '测试'),
    message('assistant', [{ type: 'tool_use', id: 'create', name: 'TaskCreate', input: { subject: 'SDK' } }]),
    message('user', [{ type: 'tool_result', tool_use_id: 'create' }], { toolUseResult: { task: { id: '1', subject: 'SDK' } } }),
    message('assistant', '子 Agent 正文', { parentToolUseId: 'spawn' }),
  ])
  expect(claudePlan(history.items)).toEqual([{ step: 'SDK', status: 'pending' }])
  expect(history.items.some(entry => entry.item.text === '子 Agent 正文')).toBe(false)
})
it('keeps unresolved live child tools running and does not project unconfirmed plans', () => {
  const messages: ClaudeSessionMessage[] = [
    { type: 'user', uuid: 'u', sessionId: 'p', parentToolUseId: null, timestamp: null, message: { content: '任务' } },
    { type: 'assistant', uuid: 'a', sessionId: 'p', parentToolUseId: null, timestamp: null,
      message: { content: [{ type: 'tool_use', id: 'todo', name: 'TodoWrite', input: { todos: [{ content: '写代码', status: 'pending' }] } }] } },
  ]
  const history = hydrateClaudeHistory(messages, { settleTools: false })
  expect(history.items[1].item.status).toBe('inProgress')
  expect(claudePlan(hydrateClaudeHistory(messages).items)).toEqual([])
})
it('records structured results on live tools and ignores child events', () => {
  let detail = emptyThreadDetail({ id: 'parent' } as never)
  detail = reduceClaudeEvent(detail, { method: 'tool/started', params: { turnId: 't', itemId: 'x', toolName: 'TaskCreate', input: { subject: '构建' } } })
  detail = reduceClaudeEvent(detail, { method: 'tool/completed', params: { turnId: 't', itemId: 'x', result: { task: { id: '3', subject: '构建' } } } })
  expect(claudePlan(detail.items)).toEqual([{ step: '构建', status: 'pending' }])
  expect(reduceClaudeEvent(detail, { method: 'message/completed', params: { turnId: 't', parentToolUseId: 'spawn', itemId: 'child', text: 'child' } })).toBe(detail)
})
it('keeps native child assistant messages in order and exposes tool text without image payloads', () => {
  const m = (type: ClaudeSessionMessage['type'], uuid: string, content: unknown): ClaudeSessionMessage => ({
    type, uuid, sessionId:'provider',parentToolUseId:null,timestamp:null,message:{content},
  })
  const history = hydrateClaudeHistory([
    m('user','u','task'),
    m('assistant','a',[{type:'text',text:'先检查'},{type:'tool_use',id:'bash',name:'Bash',input:{command:'fixture'}}]),
    m('user','r',[{type:'tool_result',tool_use_id:'bash',content:[{type:'text',text:'stdout'},{type:'image',data:'never copy encoded image'}]}]),
    m('assistant','b',[{type:'text',text:'再核对'},{type:'tool_use',id:'read',name:'Read',input:{file_path:'fixture'}}]),
  ],{separateAssistantMessages:true,unresolvedToolStatus:'interrupted'})
  expect(history.items.map(entry=>entry.item.type)).toEqual(['userMessage','agentMessage','commandExecution','agentMessage','dynamicToolCall'])
  expect(history.items[1].item.phase).toBe('commentary')
  expect(history.items[2].item.aggregatedOutput).toBe('stdout\n[非文字工具输出]')
  expect(history.items[4].item.status).toBe('interrupted')
  expect(JSON.stringify(history.items)).not.toContain('never copy encoded image')
})

it('retains each historical turn plan when later turns update the same native task', () => {
  const create = mutation('TaskCreate', {subject:'构建'}, {task:{id:'1',subject:'构建'}})
  const update = { ...mutation('TaskUpdate', {taskId:'1',status:'completed'}), turnId:'next' }
  const snapshots = claudePlansByTurn([create, update])
  expect(snapshots.get('turn')).toEqual([{step:'构建',status:'pending'}])
  expect(snapshots.get('next')).toEqual([{step:'构建',status:'completed'}])
})
