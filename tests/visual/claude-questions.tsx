// Production conversation and persistent question card; fixture Provider input.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ConversationHeader, ConversationView } from '../../src/features/conversation/ConversationView'
import { Composer } from '../../src/features/conversation/Composer'
import { approvalRequestFromSnapshot } from '../../src/core/claude/approvalState'
import { claudeQuestionAnswer } from '../../src/core/claude/questions'
import { runtime } from '../../src/core/runtime/bridge'
import type { ApprovalRequest, Thread, ThreadItemEntry, Workspace } from '../../src/core/domain/codex'
import '../../src/styles.css'
import '../../src/features/notifications/notifications.css'
const params = new URLSearchParams(location.search)
const workspace: Workspace = { root: '/workspace/codex-harness', checkoutRoot: '/workspace/codex-harness', name: 'codex-harness', branch: 'feat/claude-questions', sha: null, createdAt: 1, lastOpenedAt: 1 }
const thread: Thread = { id: 'claude:question', provider: 'claude', name: 'Claude 结构化提问', preview: '', cwd: workspace.root, createdAt: 1, updatedAt: 1, recencyAt: 1, status: { type: 'active' }, ephemeral: false, canAcceptDirectInput: true }
const request = approvalRequestFromSnapshot({ requestId: 'ask-fixture', sessionId: thread.id, turnId: 'turn', toolName: 'AskUserQuestion', suggestions: [], input: { questions: [
  { question: '提问界面采用哪种方式？', header: '展示方式', multiSelect: false, options: [{ label: '复用现有提问卡片', description: '沿用当前布局、键盘操作和提交方式' }, { label: '独立弹窗', description: '在单独窗口中回答' }] },
  { question: '这次需要覆盖哪些交互？', header: '交互范围', multiSelect: true, options: [{ label: '切换会话恢复草稿', description: '返回会话后继续未完成的回答' }, { label: '失败后保留答案', description: '提交失败时可以重试' }, { label: '跳过问题继续', description: '让 Claude 按已有信息继续执行' }] },
] } })
const drafts = new Map<string, string>()
runtime.getAppState = async key => drafts.get(key) ?? null
runtime.setAppState = async (key, value) => { drafts.set(key, value) }
runtime.recordClientDiagnostic = async () => {}
const preview = { submissions: 0, result: null as unknown, stopped: false }
Object.assign(window, { questionPreview: preview })
const noop = () => {}
function Preview() {
  const [selected, setSelected] = useState(true), [waiting, setWaiting] = useState(true)
  const current = selected ? thread : { ...thread, id: 'claude:other', name: '另一段会话' }
  const items: ThreadItemEntry[] = selected ? [
    { turnId: 'turn', item: { id: 'user', type: 'userMessage', content: [{ type: 'text', text: '开放 Claude 的结构化提问，沿用现有界面。', text_elements: [] }] } },
    { turnId: 'turn', item: { id: 'assistant', type: 'agentMessage', text: waiting ? '实现前有两个选择需要你确认。' : preview.stopped ? '本轮已停止。' : '已收到回答，可以继续执行。', phase: 'commentary' } },
  ] : []
  const answer = async (pending: ApprovalRequest, response: unknown) => {
    preview.submissions++
    if (params.has('fail') && preview.submissions === 1) throw new Error('Fixture send failed')
    preview.result = claudeQuestionAnswer(pending, response)
    setWaiting(false)
  }
  return <div className="app-shell" data-theme={params.get('theme') ?? 'light'} data-flavor="stable">
    <aside className="sidebar"><div className="brand-row"><span className="brand-name">Codex Harness</span></div><button className={`thread-row ${selected ? 'selected' : ''}`} onClick={() => setSelected(true)}>Claude 结构化提问</button><button className={`thread-row ${!selected ? 'selected' : ''}`} onClick={() => setSelected(false)}>另一段会话</button></aside>
    <main className="main-pane"><div className="notification-conversation">
      <ConversationHeader thread={current} workspace={workspace} gitContextResolved archived={false} isWorking={selected && waiting} pinned={false} workspaceChanging={false} onRename={noop} onArchive={noop} onUnarchive={noop} onTogglePinned={noop} onChooseWorkspace={noop} />
      <div className="tab-bar"><div className="thread-tabs"><button className="active">对话</button></div><div className="notification-tab-tools"><span className="connection-state claude"><span />Claude · Agent SDK</span></div></div>
      <ConversationView key={current.id} threadId={current.id} provider="claude" items={items} turns={[]} cwd={workspace.root} approvals={selected && waiting ? [request] : []} workspace={workspace} workspaces={[workspace]} workspaceChanging={false} initialScrollTop={0} scrollToLatestRequest={0} hasOlderTurns={false} loadingOlderTurns={false} onAnswerApproval={answer} onLoadOlderTurns={noop} onScrollPosition={noop} onWorkspaceChange={noop} onChooseWorkspace={noop} rawMode={false} working={selected && waiting} workingTurnId={selected && waiting ? 'turn' : null} workingStartedAt={null} onRawModeToggle={noop} />
      <div className="input-column"><Composer threadId={current.id} provider="claude" disabled={false} working={selected && waiting} foreignActive={false} busy={false} contextUsage={null} workspaceRoot={workspace.root} sendShortcut="mod-enter" focusRequest={0} autoFocus={false} models={[]} settings={{ model: 'fixture', effort: 'high', serviceTier: null, approvalPolicy: 'never', approvalsReviewer: 'user', sandboxMode: 'danger-full-access' }} claudeModels={[]} claudeSettings={{ model: 'fixture', modelDisplayName: '示例模型', effort: 'high', permissionMode: 'bypassPermissions' }} rawMode={false} followUpMode="interject" onSettingsChange={noop} onClaudeSettingsChange={noop} onFollowUpModeChange={noop} onCommand={noop} onStop={() => { preview.stopped = true; setWaiting(false) }} onSend={async () => {}} /></div>
    </div></main>
  </div>
}
createRoot(document.getElementById('root')!).render(<Preview />)
