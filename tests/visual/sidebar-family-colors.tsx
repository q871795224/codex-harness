// Real production sidebar and conversation components; synthetic sessions, no native/model calls.
import { useState, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { Sidebar } from '../../src/features/navigation/Sidebar'
import { ConversationHeader, ConversationView } from '../../src/features/conversation/ConversationView'
import { Composer } from '../../src/features/conversation/Composer'
import type { Thread, ThreadItemEntry, Turn, Workspace } from '../../src/core/domain/codex'
import { runtime } from '../../src/core/runtime/bridge'
import '../../src/styles.css'
const params = new URLSearchParams(location.search)
const noop = () => {}
runtime.recordClientDiagnostic = async () => {}
const workspace: Workspace = {root:'/workspace/codex-harness',checkoutRoot:'/workspace/codex-harness',name:'codex-harness',branch:'feat/sidebar-session-family-colors',sha:null,createdAt:1,lastOpenedAt:1}
const now = Math.floor(Date.now()/1000)
function session(id:string, name:string, extra:Partial<Thread>={}):Thread {
 return {id,name,preview:'',cwd:workspace.root,createdAt:now,updatedAt:now,recencyAt:now,status:{type:'idle'},ephemeral:false,canAcceptDirectInput:true,...extra}
}
const parent = session('release','发布协调与进展汇总',{harnessRelay:true})
const threads = [
 parent,
 session('release-check','检查兼容性与回归结果',{harnessRelayParent:'release'}),
 session('release-docs','整理交付文档',{harnessRelayParent:'release'}),
 session('router','工作区 Router 优化',{harnessRelay:true}),
 session('router-check','排查路由缓存命中',{harnessRelayParent:'router'}),
 session('sidebar','侧栏会话分组配色'),
 session('pet','桌面宠物交互优化'),
 session('api','API Workbench 调试'),
 session('cost','Token 用量与费用分析'),
 session('skills','Skill 发现与加载'),
 session('claude:review','Claude 项目代码审查',{provider:'claude',harnessRelay:true}),
 session('claude:review-ui','审查界面与可访问性',{provider:'claude',harnessRelayParent:'claude:review'}),
 session('claude:review-test','检查测试覆盖',{provider:'claude',harnessRelayParent:'claude:review'}),
 session('claude:research','方案调研与对比',{provider:'claude',harnessRelay:true}),
 session('claude:research-docs','核对官方文档',{provider:'claude',harnessRelayParent:'claude:research'}),
 session('claude:notes','整理项目长期记忆',{provider:'claude'}),
]
const entries:ThreadItemEntry[]=[{turnId:'turn-1',item:{id:'u',type:'userMessage',content:[{type:'text',text:'检查这一轮的交付进展，汇总兼容性验证和文档整理结果。',text_elements:[]}]}},{turnId:'turn-1',item:{id:'a',type:'agentMessage',text:'兼容性验证和文档整理已完成。构建与回归检查通过，交付说明已更新，可以开始验收。',phase:'final_answer'}}]
const turns:Turn[]=[{id:'turn-1',items:entries.map(e=>e.item),status:'completed',startedAt:1,completedAt:2,durationMs:1,error:null}]
const shared:ComponentProps<typeof Sidebar> = {workspaces:[workspace],threads,threadRoots:Object.fromEntries(threads.map(t=>[t.id,workspace.root])),threadStates:{},workingThreadIds:{},selectedThreadId:null,viewMode:'active',navigationLayout:params.get('layout')==='workspace'?'workspace':'list',threadSort:'manual',workspaceSort:'stable',manualThreadOrder:threads.map(t=>t.id),pinnedThreadIds:[],pinnedWorkspaceRoots:[],sidebarUnpinnedCount:10,sidebarWidth:300,sidebarCollapsed:false,sidebarListSplitRatio:.6,creatingThread:false,archivingOldThreads:false,newThreadProvider:'codex',claudeStatus:{available:true,running:true,managed:true,claudePath:null,daemonPath:null,nodePath:null,socketPath:null,error:null},onNewThread:noop,onNewRelayThread:noop,onToggleNewThreadProvider:noop,onSelectThread:noop,onSelectWorkspace:noop,onArchiveOldThreads:noop,onSearch:noop,onRefresh:noop,onViewMode:noop,onNavigationLayout:noop,onThreadSort:noop,onWorkspaceSort:noop,onManualThreadOrder:noop,onToggleThreadPinned:noop,onToggleWorkspacePinned:noop,onSidebarWidth:noop,onSidebarListSplitRatio:noop,onOpenSettings:noop,onOpenPlugins:noop,onVisibleThreadOrder:noop,onOpenNotifications:noop}
function Preview(){
 const [thread,setThread]=useState(parent), [chosen,setChosen]=useState(true)
 return <div className="app-shell" data-theme={params.get('theme')??'light'} data-flavor="stable">
 <Sidebar {...shared} selectedThreadId={thread.id} onSelectThread={id=>setThread(threads.find(t=>t.id===id)!)} />
 <main className="main-pane"><div className="notification-conversation">
 <ConversationHeader thread={thread} workspace={chosen?workspace:null} gitContextResolved archived={false} isWorking={false} pinned={false} workspaceChanging={false} automaticWorkspace={!chosen} canChangeWorkspace onRename={noop} onArchive={noop} onUnarchive={noop} onTogglePinned={noop} onChooseWorkspace={noop} onOpenThread={()=>setThread(parent)}/>
 <div className="tab-bar"><div className="thread-tabs"><button className="active">对话</button></div><div className="notification-tab-tools"><span className="connection-state"><span/>{thread.provider === 'claude' ? 'Claude · Agent SDK' : 'Codex · App Server'}</span></div></div>
 <ConversationView threadId={thread.id} provider={thread.provider ?? 'codex'} items={entries} turns={turns} cwd={thread.cwd} approvals={[]} workspace={chosen?workspace:null} workspaces={[workspace]} workspaceChanging={false} automaticWorkspace={!chosen} initialScrollTop={0} scrollToLatestRequest={0} hasOlderTurns={false} loadingOlderTurns={false} onAnswerApproval={noop} onLoadOlderTurns={noop} onScrollPosition={noop} onWorkspaceChange={()=>setChosen(true)} onChooseWorkspace={noop} rawMode={false} working={false} workingTurnId={null} workingStartedAt={null} onRawModeToggle={noop} onForkTurn={noop}/>
 <div className="input-column"><Composer threadId={thread.id} provider={thread.provider ?? 'codex'} disabled={false} working={false} foreignActive={false} busy={false} contextUsage={null} workspaceRoot={thread.cwd} sendShortcut="mod-enter" focusRequest={0} autoFocus={false} models={[]} settings={{model:'fixture',effort:'high',serviceTier:null,approvalPolicy:'never',approvalsReviewer:'user',sandboxMode:'danger-full-access'}} claudeModels={[]} claudeSettings={{model:'fixture',modelDisplayName:'示例模型',effort:'high',permissionMode:'bypassPermissions'}} rawMode={false} followUpMode="interject" onSettingsChange={noop} onClaudeSettingsChange={noop} onFollowUpModeChange={noop} onCommand={noop} onStop={noop} onSend={async()=>{}}/></div>
 </div></main></div>
}
createRoot(document.getElementById('root')!).render(<Preview/>)
