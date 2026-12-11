// Production components, synthetic data and in-memory bridge responses; no model/native calls.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ConversationHeader, ConversationView } from '../../src/features/conversation/ConversationView'
import { Composer } from '../../src/features/conversation/Composer'
import { RouterFeedbackCard } from '../../src/features/conversation/RouterFeedbackCard'
import { AsyncWaitPanel } from '../../src/core/async-waits/AsyncWaitPanel'
import { runtime } from '../../src/core/runtime/bridge'
import type { AsyncWaitTask } from '../../src/core/async-waits/types'
import type { Thread, ThreadItemEntry, Turn, Workspace } from '../../src/core/domain/codex'
import type { RouteRecord } from '../../src/core/workspace-router/service'
import '../../src/styles.css'
import '../../src/features/notifications/notifications.css'
const params=new URLSearchParams(location.search), scene=params.get('scene')??'fresh'
const workspace:Workspace={root:'/workspace/codex-harness',checkoutRoot:'/workspace/codex-harness',name:'codex-harness',branch:'feat/claude-p1-parity',sha:null,createdAt:1,lastOpenedAt:1}
const parent:Thread={id:'claude:source',provider:'claude',name:'补齐 Claude 会话能力',preview:'',cwd:workspace.root,createdAt:1,updatedAt:1,recencyAt:1,status:{type:'idle'},ephemeral:false,canAcceptDirectInput:true}
const entries:ThreadItemEntry[]=[{turnId:'turn-1',item:{id:'u',type:'userMessage',content:[{type:'text',text:'检查 Claude 会话的异步任务恢复逻辑。',text_elements:[]}]}},{turnId:'turn-1',item:{id:'a',type:'agentMessage',text:'恢复流程已核对，异步任务会在来源会话空闲后继续。自定义检查仍需用户批准。',phase:'final_answer'}}]
const turns:Turn[]=[{id:'turn-1',items:entries.map(e=>e.item),status:'completed',startedAt:1,completedAt:2,durationMs:1,error:null}]
const route:RouteRecord={id:'r',threadId:parent.id,sourceMessageId:'native-user',sourceTurnId:'turn-1',createdAt:1,completedAt:2,durationMs:1,model:'chinese-decision-2b',effort:'',promptVersion:6,candidates:[{...workspace,description:''}],choice:{primary:workspace.root,related:[]},status:'started',feedback:'pending',actualWorkspace:null,history:[]}
const tasks:AsyncWaitTask[]=[{id:'claude-sleep',threadId:parent.id,cwd:workspace.root,title:'等待构建任务结束',continuation:'核对结果后继续；不自动发布。',status:'ready',target:{type:'sleep',wakeAt:Date.now()/1000},approved:true,revision:1,createdAt:1,updatedAt:2,deadline:9999999999,nextCheckAt:9999999999,lastCheckedAt:2,failures:0,summary:'已到唤醒时间，等待来源 Claude 会话空闲',lastObservation:'等待时间已到',deliveryFailures:0,nextDeliveryAt:0,turnId:null,deliveryId:null},
 {id:'claude-custom',threadId:parent.id,cwd:workspace.root,title:'等待指定服务恢复',continuation:'重新核对授权范围内的任务',condition:'只读状态检查返回 ready',checkerSource:'import json\nprint(json.dumps({"status": "waiting", "summary": "等待服务恢复"}))' ,status:'awaitingApproval',target:{type:'custom'},approved:false,revision:1,createdAt:1,updatedAt:2,deadline:9999999999,nextCheckAt:9999999999,lastCheckedAt:null,failures:0,summary:'等待用户确认',lastObservation:null,deliveryFailures:0,nextDeliveryAt:0,turnId:null,deliveryId:null}]
let onChanged:(()=>void)|undefined
runtime.listAsyncWaits=async()=>({data:tasks,schedulerError:null})
runtime.listenAsyncWaits=async listener=>{onChanged=listener;return()=>{onChanged=undefined}}
runtime.reviewAsyncWait=async(id,_rev,approve)=>{const task=tasks.find(t=>t.id===id)!;task.status=approve?'waiting':'cancelled';task.revision++;onChanged?.();return task}
runtime.recordClientDiagnostic=async()=>{}
const noop=()=>{}
function Preview(){
 const [thread,setThread]=useState(parent),[tab,setTab]=useState(scene==='wait'?'wait':'chat'),[chosen,setChosen]=useState(scene!=='fresh'),[feedback,setFeedback]=useState(route)
 const fork=()=>setThread({...parent,id:'claude:fork',forkedFromId:parent.id,name:parent.name+' (fork)'})
 return <div className="app-shell" data-theme={params.get('theme')??'light'} data-flavor="stable">
 <aside className="sidebar"><div className="brand-row"><span className="brand-name">Codex Harness</span></div><button className="thread-row selected">{thread.name}</button></aside>
 <main className="main-pane"><div className="notification-conversation">
 <ConversationHeader thread={thread} workspace={chosen?workspace:null} gitContextResolved archived={false} isWorking={false} pinned={false} workspaceChanging={false} automaticWorkspace={!chosen} canChangeWorkspace onRename={noop} onArchive={noop} onUnarchive={noop} onTogglePinned={noop} onChooseWorkspace={noop} onOpenThread={()=>setThread(parent)}/>
 <div className="tab-bar"><div className="thread-tabs"><button className={tab==='chat'?'active':''} onClick={()=>setTab('chat')}>对话</button><button className={tab==='wait'?'active':''} onClick={()=>setTab('wait')}>异步任务</button></div><div className="notification-tab-tools"><span className="connection-state claude"><span/>Claude · Agent SDK</span></div></div>
 {tab==='wait'?<AsyncWaitPanel threadId={thread.id} view="page"/>:<ConversationView threadId={thread.id} provider="claude" items={scene==='fresh'?[]:entries} turns={scene==='fresh'?[]:turns} cwd={thread.cwd} approvals={[]} workspace={chosen?workspace:null} workspaces={[workspace]} workspaceChanging={false} automaticWorkspace={!chosen} initialScrollTop={0} scrollToLatestRequest={0} hasOlderTurns={false} loadingOlderTurns={false} onAnswerApproval={noop} onLoadOlderTurns={noop} onScrollPosition={noop} onWorkspaceChange={()=>setChosen(true)} onChooseWorkspace={noop} rawMode={false} working={false} workingTurnId={null} workingStartedAt={null} onRawModeToggle={noop} onForkTurn={fork} banners={scene==='routed'&&thread.id===parent.id&&<RouterFeedbackCard record={feedback} canCorrect onFeedback={async accurate=>setFeedback({...feedback,feedback:accurate?'accurate':'inaccurate'})} onCorrect={async()=>{}}/>}/>}
 {tab==='chat'&&<div className="input-column"><Composer threadId={thread.id} provider="claude" disabled={false} working={false} foreignActive={false} busy={false} contextUsage={null} workspaceRoot={thread.cwd} sendShortcut="mod-enter" focusRequest={0} autoFocus={false} models={[]} settings={{model:'fixture',effort:'high',serviceTier:null,approvalPolicy:'never',approvalsReviewer:'user',sandboxMode:'danger-full-access'}} claudeModels={[]} claudeSettings={{model:'fixture',modelDisplayName:'示例模型',effort:'high',permissionMode:'bypassPermissions'}} rawMode={false} followUpMode="interject" onSettingsChange={noop} onClaudeSettingsChange={noop} onFollowUpModeChange={noop} onCommand={noop} onStop={noop} onSend={async()=>{}}/></div>}
 </div></main></div>
}
createRoot(document.getElementById('root')!).render(<Preview/> )
