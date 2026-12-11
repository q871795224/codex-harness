import { beforeEach, expect, it, vi } from 'vitest'
import { runtime } from '../runtime/bridge'
import { appServer } from '../runtime/appServerClient'
import { routingExamples } from './examples'
import { textInput } from '../domain/codex'
vi.mock('../runtime/bridge',()=>({runtime:{routerCorrections:vi.fn(),listClaudeSessions:vi.fn(),readClaudeHistory:vi.fn()}}))
vi.mock('../runtime/appServerClient',()=>({appServer:{listTurns:vi.fn()}}))
let index=0
beforeEach(()=>{vi.clearAllMocks();index++
 vi.mocked(runtime.routerCorrections).mockResolvedValue([{threadId:'claude:source-'+index,sourceTurnId:'local-turn',sourceMessageId:'native-request',wrong:'/wrong',correct:'/right'}])
 vi.mocked(runtime.listClaudeSessions).mockImplementation(async archived=> archived?[{id:'claude:source-'+index,providerSessionId:'native-session',cwd:'/cwd'} as never]:[])
 vi.mocked(runtime.readClaudeHistory).mockResolvedValue({messages:[
  {type:'user',uuid:'different',sessionId:'native-session',parentToolUseId:null,timestamp:null,message:{content:'不得代替来源'}},
  {type:'user',uuid:'native-request',sessionId:'native-session',parentToolUseId:null,timestamp:null,message:{content:'right 工作区接口需求'}},
 ]})
})
const candidates=['/wrong','/right'].map(root=>({root,name:root.slice(1),checkoutRoot:root,description:''}))
it('reads an archived Claude source by exact native UUID rather than the selected conversation or local turn ID',async()=>{
 expect(await routingExamples([textInput('right 接口')],candidates)).toEqual([{request:'right 工作区接口需求',wrong:'/wrong',correct:'/right'}])
 expect(appServer.listTurns).not.toHaveBeenCalled()
 expect(runtime.readClaudeHistory).toHaveBeenCalledWith('claude:source-'+index,'/cwd','native-session')
})
it('does not substitute a different or child message when the recorded source is missing',async()=>{
 vi.mocked(runtime.readClaudeHistory).mockResolvedValue({messages:[{type:'user',uuid:'native-request',sessionId:'native-session',parentToolUseId:'child',timestamp:null,message:{content:'right child'}}]})
 expect(await routingExamples([textInput('right')],candidates)).toEqual([])
})
