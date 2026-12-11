// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { runtime } from '../../core/runtime/bridge'
import type { ClaudeNativeAgent } from '../../core/claude/types'
import type { Thread } from '../../core/domain/codex'
import { NativeAgentView } from './NativeAgentView'
import { NativePlan } from './NativeProgress'
import { useNativeAgents } from './useNativeAgents'
import { RelayDock } from '../navigation/RelayDock'
vi.mock('../../core/runtime/bridge', () => ({ runtime: {
  listClaudeAgents: vi.fn(), readClaudeAgentHistory: vi.fn(), stopClaudeAgent: vi.fn(),
  listenClaudeEvents: vi.fn().mockResolvedValue(() => {}),
  listenClaudeTransport: vi.fn().mockResolvedValue(() => {}),
} }))
const parent: Thread = { id: 'claude:parent', provider:'claude', sessionId:'provider', name:'主会话', preview:'', cwd:'/fixture',
  createdAt:1, updatedAt:1, recencyAt:1, status:{type:'idle'}, ephemeral:false, canAcceptDirectInput:true }
const first: ClaudeNativeAgent = {id:'one',title:'检查 SDK',toolUseId:'spawn',status:'running',background:true}
let agents: ClaudeNativeAgent[]
beforeEach(() => {
  vi.clearAllMocks()
  agents = [first, {id:'two',title:'检查测试',status:'completed',background:false}]
  vi.mocked(runtime.listClaudeAgents).mockImplementation(async()=>({agents:[...agents]}))
  vi.mocked(runtime.readClaudeAgentHistory).mockImplementation(async(_session,_cwd,id)=>({messages:[
    {type:'user',uuid:'u',parentToolUseId:null,timestamp:null,sessionId:'provider',message:{content:`${id} 的任务`}},
    {type:'assistant',uuid:'a',parentToolUseId:null,timestamp:null,sessionId:'provider',message:{content:`${id} 的结果`}},
  ]}))
  vi.mocked(runtime.stopClaudeAgent).mockResolvedValue(undefined)
})
afterEach(cleanup)
function Fixture() {
  const [draft,setDraft] = useState('父会话草稿')
  const service = useNativeAgents(parent,false)
  return <div>
    <div hidden={!!service.selected}><textarea aria-label="父会话输入" value={draft} onChange={event=>setDraft(event.target.value)} /></div>
    {service.selected && <NativeAgentView key={service.selected.id} parent={parent} agent={service.selected} pendingApprovals={0} onBack={service.close} />}
    <RelayDock current={parent} threads={[parent]} threadStates={{}} workingThreadIds={{}} onOpen={()=>{}}
      nativeAgents={service.agents} selectedAgentId={service.selected?.id} onOpenAgent={service.open} onBackFromAgent={service.close} />
  </div>
}
it('opens the child transcript from the shared dock and returns without losing the parent draft', async()=>{
  render(<Fixture />)
  fireEvent.change(screen.getByLabelText('父会话输入'),{target:{value:'未发送的修改'}})
  fireEvent.click(await screen.findByTitle('检查 SDK'))
  expect(await screen.findByText('one 的结果')).toBeTruthy()
  expect(vi.mocked(runtime.readClaudeAgentHistory)).toHaveBeenCalledWith('claude:parent','/fixture','one','provider')
  expect(screen.queryByRole('textbox')).toBeNull()
  fireEvent.click(screen.getByTitle('返回主会话：主会话'))
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('未发送的修改')
})
it('cancels stopping, stops only the selected child, and waits for the provider state', async()=>{
  render(<Fixture />)
  fireEvent.click(await screen.findByTitle('检查 SDK'))
  fireEvent.click(await screen.findByRole('button',{name:'停止此 Agent'}))
  fireEvent.click(screen.getByRole('button',{name:'取消'}))
  expect(runtime.stopClaudeAgent).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'停止此 Agent'}))
  fireEvent.click(screen.getByRole('button',{name:'确认停止'}))
  await waitFor(()=>expect(runtime.stopClaudeAgent).toHaveBeenCalledExactlyOnceWith('claude:parent','one'))
  expect(screen.getByRole('button',{name:'等待停止…'}).hasAttribute('disabled')).toBe(true)
  agents = [{...first,status:'stopped'},agents[1]]
  await act(async()=>{ vi.mocked(runtime.listenClaudeEvents).mock.calls.at(-1)![0]({method:'agent/updated',params:{sessionId:parent.id}}) })
  expect(await screen.findByText('已停止')).toBeTruthy()
  expect(screen.queryByRole('button',{name:'停止此 Agent'})).toBeNull()
  fireEvent.click(screen.getByTitle('检查测试'))
  expect(await screen.findByText('two 的结果')).toBeTruthy()
  expect(screen.queryByRole('button',{name:'停止此 Agent'})).toBeNull()
})
it('shows history failures and retries without starting a model or hiding the return entry',async()=>{
  vi.mocked(runtime.readClaudeAgentHistory).mockRejectedValueOnce(new Error('读取失败'))
  render(<Fixture />)
  fireEvent.click(await screen.findByTitle('检查 SDK'))
  expect(await screen.findByRole('alert')).toHaveProperty('textContent','读取失败重试')
  expect(screen.getByTitle('返回主会话：主会话')).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'重试'}))
  expect(await screen.findByText('one 的结果')).toBeTruthy()
})
it('keeps a plan visible independently of process collapse and updates its native progress',()=>{
  const {rerender} = render(<NativePlan steps={[{step:'SDK',status:'pending'}]} />)
  expect(screen.getByText('已完成 0/1')).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:/执行计划/}))
  expect(screen.queryByText('SDK')).toBeNull()
  rerender(<NativePlan steps={[{step:'SDK',status:'completed'}]} />)
  expect(screen.getByText('已完成 1/1')).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:/执行计划/}))
  expect(screen.getByText('SDK')).toBeTruthy()
})

it('keeps the child open when parent activity changes and refreshes after reconnect', async () => {
  const { result, rerender } = renderHook(({ working }) => useNativeAgents(parent, working), {initialProps:{working:true}})
  await waitFor(() => expect(result.current.agents.length).toBe(2))
  act(() => result.current.open('one'))
  rerender({working:false})
  expect(result.current.selected?.id).toBe('one')
  agents = [{...first,status:'unknown'}]
  await act(async () => { vi.mocked(runtime.listenClaudeTransport).mock.calls.at(-1)![0]({kind:'connected'}) })
  await waitFor(() => expect(result.current.selected?.status).toBe('unknown'))
})
