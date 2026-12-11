// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach,beforeEach,expect,it,vi } from 'vitest'
import { runtime } from '../../core/runtime/bridge'
import { useClaudeHarness } from './useClaudeHarness'
import type { ClaudeSessionRecord } from '../../core/claude/types'
vi.mock('../../core/runtime/bridge',()=>({runtime:{
 getAppState:vi.fn(),setAppState:vi.fn(),listenClaudeEvents:vi.fn().mockResolvedValue(()=>{}),listenClaudeTransport:vi.fn().mockResolvedValue(()=>{}),
 claudeRuntimeStatus:vi.fn().mockResolvedValue({available:true}),claudeRequest:vi.fn().mockResolvedValue({activeTurns:[],pendingApprovals:[]}),
 listClaudeSessions:vi.fn(),listClaudeModels:vi.fn().mockResolvedValue({models:[]}),readClaudeHistory:vi.fn(),forkClaudeHistory:vi.fn(),upsertClaudeSession:vi.fn(),
 projectDocThreadBinding:vi.fn().mockResolvedValue({projectId:'project'}),projectDocBindThread:vi.fn().mockResolvedValue(undefined),
}}))
const source:ClaudeSessionRecord={id:'claude:source',providerSessionId:'native-source',cwd:'/checkout',title:'原会话',archived:false,createdAt:1,updatedAt:1}
let storage:Map<string,string>
beforeEach(()=>{
 vi.clearAllMocks()
 storage=new Map([['claude.sessionSettings',JSON.stringify({[source.id]:{model:'fixed-model',modelOption:'catalog-alias',modelDisplayName:'模型名',effort:'high',permissionMode:'acceptEdits'}})]])
 vi.mocked(runtime.getAppState).mockImplementation(async key=>storage.get(key)??null)
 vi.mocked(runtime.setAppState).mockImplementation(async(key,value)=>{storage.set(key,value)})
 vi.mocked(runtime.listClaudeSessions).mockResolvedValue([source])
 vi.mocked(runtime.readClaudeHistory).mockResolvedValue({messages:[
  {type:'user',uuid:'user',sessionId:'native-source',parentToolUseId:null,timestamp:null,message:{content:'request'}},
  {type:'assistant',uuid:'first-fragment',sessionId:'native-source',parentToolUseId:null,timestamp:null,message:{content:'part one'}},
  {type:'assistant',uuid:'last-fragment',sessionId:'native-source',parentToolUseId:null,timestamp:null,message:{content:'part two'}},
 ]})
 vi.mocked(runtime.forkClaudeHistory).mockResolvedValue({sessionId:'native-fork'})
 vi.mocked(runtime.upsertClaudeSession).mockImplementation(async input=>({...source,...input}))
})
afterEach(cleanup)
it('uses the last native fragment, inherits settings and binds the project before opening',async()=>{
 const {result}=renderHook(()=>useClaudeHarness())
 await waitFor(()=>expect(result.current.loaded).toBe(true))
 act(()=>result.current.selectSession(source.id))
 await waitFor(()=>expect(result.current.details[source.id]?.items.length).toBe(2))
 let id:string|undefined
 await act(async()=>{id=await result.current.forkSession(source.id,'claude-history:user')})
 expect(id).toBe('claude:native-fork')
 expect(runtime.forkClaudeHistory).toHaveBeenCalledWith(source.id,'/checkout','native-source','last-fragment')
 expect(result.current.settingsForSession(id!)).toEqual(result.current.settingsForSession(source.id))
 expect(runtime.projectDocBindThread).toHaveBeenCalledWith(id,'project')
 expect(result.current.threads.find(thread=>thread.id===id)).toMatchObject({forkedFromId:source.id,cwd:'/checkout'})
 expect(storage.get('claude.forkSource:'+id)).toBe(source.id)
})
it('does not report a successful fork when project inheritance fails',async()=>{
 vi.mocked(runtime.projectDocBindThread).mockRejectedValueOnce(new Error('binding conflict'))
 const {result}=renderHook(()=>useClaudeHarness())
 await waitFor(()=>expect(result.current.loaded).toBe(true))
 act(()=>result.current.selectSession(source.id))
 await waitFor(()=>expect(result.current.details[source.id]?.items.length).toBe(2))
 await act(async()=>{await expect(result.current.forkSession(source.id,'claude-history:user')).rejects.toThrow('binding conflict')})
 expect(result.current.forkingTurnId).toBeNull()
 expect(result.current.sessions.some(session=>session.id==='claude:native-fork')).toBe(true)
})
