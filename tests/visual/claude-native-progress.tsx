// Production components with mocked bridge methods and synthetic in-memory data.
// No native API, persistence, model request, or actual stop action.
import { useState, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import { runtime } from '../../src/core/runtime/bridge'
import { claudeToolItem } from '../../src/core/claude/nativeProgress'
import { useNativeAgents } from '../../src/features/claude/useNativeAgents'
import { NativeAgentContext } from '../../src/features/claude/nativeAgentContext'
import { NativeAgentView } from '../../src/features/claude/NativeAgentView'
import { RelayDock } from '../../src/features/navigation/RelayDock'
import type { ClaudeAdapterEvent, ClaudeNativeAgent } from '../../src/core/claude/types'
import { Bot, ChevronDown, ChevronRight, Folder, Plus, Settings, Bell, Archive } from 'lucide-react'
import { ConversationHeader, ConversationView } from '../../src/features/conversation/ConversationView'
import { Composer } from '../../src/features/conversation/Composer'
import type { Thread, ThreadItemEntry, Turn, Workspace } from '../../src/core/domain/codex'
import '../../src/styles.css'
import './claude-native-progress.css'

const params = new URLSearchParams(location.search)
const theme = params.get('theme') ?? 'light'
const noop = () => {}
const workspace: Workspace = { root:'/workspace/codex-harness', checkoutRoot:'/workspace/codex-harness',name:'codex-harness',branch:'feat/claude-fork',sha:null,createdAt:1,lastOpenedAt:1 }
const thread: Thread = {id:'claude:review',provider:'claude',name:'补齐 Claude 会话分支能力',preview:'',cwd:workspace.root,ephemeral:false,createdAt:1,updatedAt:1,recencyAt:1,status:{type:'active',activeFlags:[]},canAcceptDirectInput:true,gitInfo:{branch:'feat/claude-fork'}}
const entries: ThreadItemEntry[] = [
 {turnId:'turn-1',item:{id:'u',type:'userMessage',content:[{type:'text',text:'给 Claude 会话加上 fork：从指定轮次创建分支，继承当前工作区、模型设置和项目绑定。',text_elements:[]}]}},
 {turnId:'turn-1',item:{id:'a',type:'agentMessage',phase:'commentary',text:'我先核对 SDK 的分支接口，再接入会话索引和项目绑定。已有会话会保留。'}},
 {turnId:'turn-1',item:{id:'cmd',type:'commandExecution',command:"rg -n 'forkSession|resumeSessionAt' sdk.d.ts",status:'completed',aggregatedOutput:'forkSession(sessionId, options)\nresumeSessionAt?: string;'}},
 {turnId:'turn-1',item:{id:'read',type:'dynamicToolCall',tool:'Read',status:'completed',prompt:'src/features/conversation/useUnifiedHarness.ts'}},
 {turnId:'turn-1',item:{id:'edit',type:'fileChange',tool:'Edit',status:'inProgress',changes:[{path:'src-tauri/src/claude_runtime.rs',kind:'update'}]}},
]
const turns: Turn[] = [{id:'turn-1',items:entries.map(e=>e.item),status:'inProgress',error:null,itemsView:'full',startedAt:Date.now()-47000,completedAt:null,durationMs:null}]
let agents = [
 {id:'inspect',toolUseId:'agent-call',turnId:'turn-1',title:'核对 SDK 分支语义',status:'running' as const,background:true},
 {id:'tests',toolUseId:'test-call',turnId:'turn-1',title:'检查现有项目绑定逻辑',status:'completed' as const,background:false},
] as ClaudeNativeAgent[]
let notify: ((event: ClaudeAdapterEvent) => void) | undefined
runtime.listenClaudeTransport = async () => () => {}
runtime.listClaudeAgents = async () => ({ agents })
runtime.listenClaudeEvents = async listener => { notify = listener; return () => { notify = undefined } }
runtime.readClaudeAgentHistory = async (_id, _cwd, agentId) => ({ messages: [
 {type:'user',uuid:'user',sessionId:'provider',parentToolUseId:null,timestamp:null,message:{content:agentId === 'inspect' ? '核对 SDK 的 forkSession 参数和消息边界，只读检查并汇报。' : '检查项目绑定逻辑。'}},
 {type:'assistant',uuid:'assistant',sessionId:'provider',parentToolUseId:null,timestamp:null,message:{content:[
  {type:'text',text:agentId === 'inspect' ? '已定位 forkSession(sessionId, options)，正在核对指定轮次分支时的消息边界。' : '找到两处需要继承项目绑定的位置。'},
  {type:'tool_use',id:'read-sdk',name:'Read',input:{file_path:'sdk.d.ts'}},
 ]}},
 {type:'user',uuid:'result',sessionId:'provider',parentToolUseId:null,timestamp:null,message:{content:[{type:'tool_result',tool_use_id:'read-sdk',content:'fixture'}]}},
] })
runtime.stopClaudeAgent = async (_id, id) => {
 agents = agents.map(a => a.id === id ? {...a,status:'stopped',summary:'已由用户停止。'} : a)
 notify?.({method:'agent/updated',params:{sessionId:thread.id}})
}
entries.splice(2,0,
 {turnId:'turn-1',item:{...claudeToolItem('todo','TodoWrite',{todos:[{content:'核对 SDK 分支参数',status:'completed'},{content:'接入会话与项目绑定',status:'in_progress'},{content:'补充分支恢复测试',status:'pending'},{content:'构建并验证',status:'pending'}]},'completed'),claudeApplied:true}},
 {turnId:'turn-1',item:claudeToolItem('agent-call','Agent',{description:'核对 SDK 分支语义',prompt:'只读核对 SDK 分支接口'},'inProgress')},
 {turnId:'turn-1',item:claudeToolItem('test-call','Agent',{description:'检查现有项目绑定逻辑'},'completed')},
)
function Preview() {
 const [dark,setDark]=useState(theme==='dark')
 const service = useNativeAgents(thread,true,entries)
 return <NativeAgentContext.Provider value={{agents:service.agents,open:service.open}}><div className="review-toolbar"><span>生产组件验收 · 演示数据</span><button onClick={()=>setDark(!dark)}>{dark?'浅色':'深色'}</button></div><div className="app-shell review-shell" data-theme={dark?'dark':'light'} data-flavor="stable" style={{'--sidebar-width':'244px'} as CSSProperties}>
 <aside className="sidebar"><div className="brand-row"><img className="brand-mark" src="/src-tauri/icons/32x32.png" onError={e=>e.currentTarget.style.display='none'} alt=""/><span className="brand-name">Codex Harness</span></div><div className="new-chat-split"><button className="new-chat-button"><Plus size={15}/>新会话</button><button className="new-chat-provider" aria-label="Claude"><Bot size={16}/></button></div><div className="review-sidebar-list"><div className="review-workspace"><Folder size={13}/>codex-harness<ChevronDown size={13}/></div><button className="thread-row selected"><span className="review-status-dot"/><span className="thread-row-title">补齐 Claude 会话分支能力</span></button><button className="thread-row"><span className="thread-row-title">核对异步任务恢复流程</span></button><button className="thread-row"><span className="thread-row-title">项目文档使用体验</span></button><div className="review-workspace"><Folder size={13}/>dns-api<ChevronRight size={13}/></div><button className="thread-row"><span className="thread-row-title">梳理域名下线流程</span></button></div><footer className="sidebar-footer"><button className="archived-toggle"><Archive size={15}/>已归档</button><button className="settings-toggle"><Settings size={15}/>设置</button><button className="notification-nav"><Bell size={15}/>通知中心</button></footer></aside>
 <main className="main-pane"><div className="notification-conversation" hidden={!!service.selected}><ConversationHeader thread={thread} workspace={workspace} gitContextResolved archived={false} isWorking pinned={false} workspaceChanging={false} canChangeWorkspace onRename={noop} onArchive={noop} onUnarchive={noop} onTogglePinned={noop} onChooseWorkspace={noop} projectName="Claude 会话能力补齐"/>
 <div className="tab-bar"><div className="thread-tabs">{['对话','待办','异步任务','提示词','团队','用量','Harness','项目','API','终端'].map((x,i)=><button className={i===0?'active':''} key={x}>{x}</button>)}</div><div className="notification-tab-tools"><span className="connection-state claude"><span/>Claude · Agent SDK</span></div></div>
 <ConversationView threadId={thread.id} provider="claude" items={entries} turns={turns} cwd={workspace.root} approvals={[]} workspace={workspace} workspaces={[workspace]} workspaceChanging={false} initialScrollTop={0} scrollToLatestRequest={0} hasOlderTurns={false} loadingOlderTurns={false} onAnswerApproval={noop} onLoadOlderTurns={noop} onScrollPosition={noop} onWorkspaceChange={noop} onChooseWorkspace={noop} rawMode={false} working workingTurnId="turn-1" workingStartedAt={null} onRawModeToggle={noop}/>
 <div className="input-column"><Composer threadId={thread.id} provider="claude" disabled={false} working foreignActive={false} busy={false} contextUsage={null} workspaceRoot={workspace.root} sendShortcut="mod-enter" focusRequest={0} autoFocus={false} models={[]} settings={{model:'',effort:'high',serviceTier:null,approvalPolicy:'never',approvalsReviewer:'user',sandboxMode:'danger-full-access'}} claudeModels={[{value:'fable',resolvedModel:'claude-fable-5-2',displayName:'Opus 5.5',description:'',supportsEffort:true,supportedEffortLevels:['low','medium','high'],supportsAdaptiveThinking:true,supportsFastMode:false,supportsAutoMode:true}]} claudeSettings={{model:'claude-fable-5-2',modelOption:'fable',modelDisplayName:'Opus 5.5',effort:'high',permissionMode:'bypassPermissions'}} rawMode={false} followUpMode="interject" onSettingsChange={noop} onClaudeSettingsChange={noop} onFollowUpModeChange={noop} onCommand={noop} onStop={noop} onSend={noop}/></div>
 </div>{service.selected && <NativeAgentView key={service.selected.id} parent={thread} agent={service.selected} pendingApprovals={0} onBack={service.close}/>}</main><RelayDock current={thread} threads={[thread]} threadStates={{}} workingThreadIds={{[thread.id]:true}} onOpen={noop} nativeAgents={service.agents} selectedAgentId={service.selected?.id} onOpenAgent={service.open} onBackFromAgent={service.close}/></div></NativeAgentContext.Provider>
}
createRoot(document.getElementById('root')!).render(<Preview/> )
