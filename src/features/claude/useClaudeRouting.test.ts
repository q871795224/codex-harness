// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtime } from '../../core/runtime/bridge'
import { textInput, type Workspace } from '../../core/domain/codex'
import { pendingRouteKey, readRouteRecord, routeWorkspace, writeRouteRecord, type RouteRecord } from '../../core/workspace-router/service'
import { useClaudeRouting } from './useClaudeRouting'
import type { useClaudeHarness } from './useClaudeHarness'
vi.mock('../../core/runtime/bridge',()=>({runtime:{getAppState:vi.fn(),setAppState:vi.fn(),routerGeneralDirectory:vi.fn(),recordClientDiagnostic:vi.fn().mockResolvedValue(undefined)}}))
vi.mock('../../core/workspace-router/service',async original=>({...await original<object>(),routeWorkspace:vi.fn()}))
const id='claude:origin'
const workspaces=[{root:'/project',checkoutRoot:'/project/worktree',name:'project'},{root:'/related',checkoutRoot:'/related',name:'related'}] as Workspace[]
let storage:Map<string,string>
let claude:ReturnType<typeof useClaudeHarness>
let record:RouteRecord
beforeEach(()=>{
 vi.clearAllMocks(); storage=new Map([[pendingRouteKey(id),'true']])
 vi.mocked(runtime.getAppState).mockImplementation(async key=>storage.get(key)??null)
 vi.mocked(runtime.setAppState).mockImplementation(async(key,value)=>{storage.set(key,value)})
 vi.mocked(runtime.routerGeneralDirectory).mockResolvedValue('/general')
 claude={sessions:[{id,cwd:'/neutral',providerSessionId:null,title:'Claude',archived:false}],
  setSessionCwd:vi.fn(async(_id,cwd)=>{claude.sessions[0].cwd=cwd}),changeSessionWorkspace:vi.fn(),notify:vi.fn(),
  sendMessage:vi.fn(async()=>({turnId:'turn',providerMessageId:'native-user',cwd:claude.sessions[0].cwd})),
 } as unknown as ReturnType<typeof useClaudeHarness>
 record={id:'route',threadId:id,sourceMessageId:null,sourceTurnId:null,status:'selected',choice:{primary:'/project',related:['/related']},candidates:workspaces.map(w=>({...w,description:''})),feedback:'pending',actualWorkspace:null,history:[],createdAt:1,completedAt:2,durationMs:1,model:'fixture',effort:'',promptVersion:6}
 vi.mocked(routeWorkspace).mockImplementation(async()=>{await writeRouteRecord(record);return record})
})
afterEach(cleanup)
it('routes before the first send using the same thread ID and stores exact native source identity',async()=>{
 const {result}=renderHook(()=>useClaudeRouting(claude,workspaces,id,false))
 await act(async()=>{await result.current.send(id,[textInput('原始需求')],'queue')})
 expect(claude.setSessionCwd).toHaveBeenCalledWith(id,'/project/worktree',true)
 expect(claude.sendMessage).toHaveBeenCalledWith(id,[textInput('原始需求'),expect.objectContaining({text:expect.stringContaining('/related')})],'queue')
 expect((await readRouteRecord(id))).toMatchObject({status:'started',sourceMessageId:'native-user',sourceTurnId:'turn'})
 expect(storage.get(pendingRouteKey(id))).toBe('false')
 expect([...storage.values()].join()).not.toContain('原始需求')
})
it('keeps the draft unsent after routing failure and retries selected routes without rerouting after send failure',async()=>{
 const {result}=renderHook(()=>useClaudeRouting(claude,workspaces,id,false))
 vi.mocked(routeWorkspace).mockRejectedValueOnce(new Error('offline'))
 await act(async()=>{await expect(result.current.send(id,[textInput('draft')],'queue')).rejects.toThrow('offline')})
 expect(claude.sendMessage).not.toHaveBeenCalled()
 expect(storage.get(pendingRouteKey(id))).toBe('true')
 vi.mocked(claude.sendMessage).mockRejectedValueOnce(new Error('send failed'))
 await act(async()=>{await expect(result.current.send(id,[textInput('draft')],'queue')).rejects.toThrow('send failed')})
 expect((await readRouteRecord(id))?.status).toBe('selected')
 await act(async()=>{await result.current.send(id,[textInput('draft')],'queue')})
 expect(routeWorkspace).toHaveBeenCalledTimes(2)
})
it('skips automatic selection after manual workspace choice, including when choosing the same directory',async()=>{
 const {result}=renderHook(()=>useClaudeRouting(claude,workspaces,id,false))
 await act(async()=>{await result.current.changeWorkspace(id,'/project')})
 await act(async()=>{await result.current.send(id,[textInput('manual')],'queue')})
 expect(routeWorkspace).not.toHaveBeenCalled()
 expect(claude.changeSessionWorkspace).toHaveBeenCalledWith(id,'/project')
})
it('serializes duplicate submissions and does not switch the active selection when routing finishes in the background',async()=>{
 let finish!:(record:RouteRecord)=>void
 vi.mocked(routeWorkspace).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
 const {result,rerender}=renderHook(({selected})=>useClaudeRouting(claude,workspaces,selected,false),{initialProps:{selected:id}})
 let sending!:ReturnType<typeof result.current.send>
 act(()=>{sending=result.current.send(id,[textInput('one')],'queue')})
 await waitFor(()=>expect(routeWorkspace).toHaveBeenCalled())
 await act(async()=>{await expect(result.current.send(id,[textInput('two')],'queue')).rejects.toThrow('正在发送')})
 rerender({selected:'codex:other'})
 await act(async()=>{await writeRouteRecord(record);finish(record);await sending})
 expect(claude.sendMessage).toHaveBeenCalledTimes(1)
 expect(claude.sendMessage).toHaveBeenCalledWith(id,expect.any(Array),'queue')
})
it('uses the existing generic directory and stops if the source is archived during selection',async()=>{
 record.choice={primary:null,related:[]}
 const {result}=renderHook(()=>useClaudeRouting(claude,workspaces,id,false))
 await act(async()=>{await result.current.send(id,[textInput('general')],'queue')})
 expect(claude.setSessionCwd).toHaveBeenCalledWith(id,'/general',true)
 storage.set(pendingRouteKey(id),'true')
 vi.mocked(routeWorkspace).mockImplementationOnce(async()=>{claude.sessions=[];return record})
 await act(async()=>{await expect(result.current.send(id,[textInput('again')],'queue')).rejects.toThrow('不可用')})
 expect(claude.sendMessage).toHaveBeenCalledTimes(1)
})
it('does not let a stale pending-state read overwrite a manual workspace selection',async()=>{
 let finish!:(value:string|null)=>void
 vi.mocked(runtime.getAppState).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
 const {result}=renderHook(()=>useClaudeRouting(claude,workspaces,id,false))
 await act(async()=>{await result.current.changeWorkspace(id,'/project')})
 await act(async()=>{finish('true')})
 expect(result.current.automatic[id]).toBe(false)
})
