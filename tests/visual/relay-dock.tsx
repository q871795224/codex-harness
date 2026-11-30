// Production navigation with isolated example data; no native APIs or model calls.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { CSSProperties } from 'react'
import type { CodexModel, Thread } from '../../src/core/domain/codex'
import { Composer } from '../../src/features/conversation/Composer'
import { RelayDock } from '../../src/features/navigation/RelayDock'
import '../../src/styles.css'

const params = new URLSearchParams(location.search)
const make = (id: string, name: string, extra: Partial<Thread> = {}): Thread => ({ id, name, preview: '', cwd: '/workspace/example', ephemeral: false, createdAt: 1, updatedAt: 1, recencyAt: 1, status: { type: 'idle' }, ...extra })
const relay = make('relay', '发布协调与进展汇总', { harnessRelay: true })
const noop = () => {}
const model: CodexModel = { id: 'example-model', model: 'example-model', displayName: 'Example Model', description: '', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'high', description: 'High' }], defaultReasoningEffort: 'high', inputModalities: ['text', 'image'], isDefault: true }
const children = ['检查兼容性与回归结果', '整理接口变更与迁移说明', '核对发布分支与构建制品', '检查这一个超过可用宽度的子会话标题是否保持在导航列内', '汇总发布准备事项'].map((name, i) => make(`child-${i}`, name, { harnessRelayParent: relay.id }))

const scenes: Record<string, Thread> = { plain: make('plain', '普通会话'), child: children[0], relay }

function Preview() {
  const [current, setCurrent] = useState(scenes[params.get('scene') ?? 'relay'] ?? relay)
  const threads = [relay, ...children]
  return <div className="app-shell" data-theme={params.get('theme') ?? 'dark'} data-interface-mode="session" style={{ '--h-sidebar-width': '284px' } as CSSProperties}>
    <aside className="sidebar" aria-label="侧栏布局占位" />
    <main className="main-pane"><div className="notification-conversation" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      <header className="thread-header"><div className="thread-title-wrap"><h1 style={{ fontSize: 17 }}>{current.name}</h1></div></header>
      <div className="tab-bar"><div className="thread-tabs"><button className="active">对话</button><button>待办</button><button>轨迹</button></div></div>
      <div className="conversation-pane"><div className="conversation-scroll"><div className="message-column"><p>这是隔离的布局验证数据。</p><p>切换会话时，正文和输入框应始终保持在同一位置。</p></div></div></div>
      <div className="input-column"><Composer disabled={false} working={false} foreignActive={false} busy={false} contextUsage={null} workspaceRoot="/workspace/example" sendShortcut="mod-enter" focusRequest={0} autoFocus={false} models={[model]} settings={{ model: model.model, effort: 'high', serviceTier: null, approvalPolicy: 'never', approvalsReviewer: 'user', sandboxMode: 'danger-full-access' }} rawMode={false} followUpMode="interject" onSettingsChange={noop} onFollowUpModeChange={noop} onCommand={noop} onStop={noop} onSend={async () => {}} /></div>
    </div></main>
    <RelayDock current={current} threads={threads} threadStates={{ 'child-2': { threadId: 'child-2', lastReadAt: null, badge: 'success' } }} workingThreadIds={{ relay: true, 'child-0': true }} onOpen={id => setCurrent(threads.find(thread => thread.id === id)!)} />
  </div>
}
createRoot(document.getElementById('root')!).render(<Preview />)
