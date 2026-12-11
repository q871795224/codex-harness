// Production Composer and conversation layout, in-memory catalog and search fixtures.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ConversationHeader, ConversationView } from '../../src/features/conversation/ConversationView'
import { Composer } from '../../src/features/conversation/Composer'
import { runtime } from '../../src/core/runtime/bridge'
import type { Thread, Workspace } from '../../src/core/domain/codex'
import '../../src/styles.css'
import '../../src/features/notifications/notifications.css'
const params = new URLSearchParams(location.search)
const workspace: Workspace = { root: '/workspace/codex-harness', checkoutRoot: '/workspace/codex-harness', name: 'codex-harness', branch: 'feat/claude-p2-composer', sha: null, createdAt: 1, lastOpenedAt: 1 }
const thread: Thread = { id: 'claude:composer', provider: 'claude', name: '补齐 Claude 输入能力', preview: '', cwd: workspace.root, createdAt: 1, updatedAt: 1, recencyAt: 1, status: { type: 'idle' }, ephemeral: false, canAcceptDirectInput: true }
const skills = [
  { name: 'harness:harness-runtime', description: '管理 Harness 设置、工作区、会话和异步等待', argumentHint: '' },
  { name: 'review', description: '检查当前工作区改动，核对实现和验证结果', argumentHint: '[范围]' },
  { name: 'frontend-design', description: '沿用现有视觉风格设计和实现前端界面', argumentHint: '' },
]
const paths = ['src/core/claude/types.ts', 'src/core/claude/history.ts', 'src/features/claude/useClaudeHarness.ts', 'docs/claude-p1.md', 'docs/Claude 会话说明.md']
runtime.listClaudeSkills = async () => ({ data: skills })
runtime.searchClaudeFiles = async (cwd, query) => ({ files: paths.filter(path => path.toLowerCase().includes(query.toLowerCase())).map(path => ({ root: cwd, path, file_name: path.split('/').pop()!, match_type: 'file' })) })
runtime.recordClientDiagnostic = async () => {}
runtime.validateComposerImage = async () => {}
const noop = () => {}
function Preview() {
  const [sent, setSent] = useState('')
  return <div className="app-shell" data-theme={params.get('theme') ?? 'light'} data-flavor="stable">
    <aside className="sidebar"><div className="brand-row"><span className="brand-name">Codex Harness</span></div><button className="thread-row selected">{thread.name}</button></aside>
    <main className="main-pane"><div className="notification-conversation">
      <ConversationHeader thread={thread} workspace={workspace} gitContextResolved archived={false} isWorking={false} pinned={false} workspaceChanging={false} onRename={noop} onArchive={noop} onUnarchive={noop} onTogglePinned={noop} onChooseWorkspace={noop} />
      <div className="tab-bar"><div className="thread-tabs"><button className="active">对话</button></div><div className="notification-tab-tools"><span className="connection-state claude"><span />Claude · Agent SDK</span></div></div>
      <ConversationView threadId={thread.id} provider="claude" items={sent ? [{ turnId: 'sent', item: { id: 'user', type: 'userMessage', content: [{ type: 'text', text: sent, text_elements: [] }] } }] : []} turns={[]} cwd={workspace.root} approvals={[]} workspace={workspace} workspaces={[workspace]} workspaceChanging={false} initialScrollTop={0} scrollToLatestRequest={0} hasOlderTurns={false} loadingOlderTurns={false} onAnswerApproval={noop} onLoadOlderTurns={noop} onScrollPosition={noop} onWorkspaceChange={noop} onChooseWorkspace={noop} rawMode={false} working={false} workingTurnId={null} workingStartedAt={null} onRawModeToggle={noop} />
      <div className="input-column"><Composer threadId={thread.id} provider="claude" disabled={false} working={false} foreignActive={false} busy={false} contextUsage={null} workspaceRoot={workspace.root} sendShortcut="mod-enter" focusRequest={0} models={[]} settings={{ model: 'fixture', effort: 'high', serviceTier: null, approvalPolicy: 'never', approvalsReviewer: 'user', sandboxMode: 'danger-full-access' }} claudeModels={[]} claudeSettings={{ model: 'fixture', modelDisplayName: '示例模型', effort: 'high', permissionMode: 'bypassPermissions' }} rawMode={false} followUpMode="interject" onSettingsChange={noop} onClaudeSettingsChange={noop} onFollowUpModeChange={noop} onCommand={noop} onStop={noop} onSend={async input => { setSent(input.filter(item => item.type === 'text').map(item => item.text).join('\n')) }} /></div>
    </div></main>
  </div>
}
createRoot(document.getElementById('root')!).render(<Preview />)
