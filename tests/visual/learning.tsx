import { useState } from 'react'
import type { CSSProperties } from 'react'
import { ConversationHeader, ConversationView } from '../../src/features/conversation/ConversationView'
import { Composer } from '../../src/features/conversation/Composer'
import type { Thread, ThreadItemEntry, Turn } from '../../src/core/domain/codex'
import { teacher } from '../../src/features/workbench/learning'
import { localDay } from '../../src/features/workbench/model'
import '../../src/features/notifications/notifications.css'
import { createRoot } from 'react-dom/client'
import { runtime } from '../../src/core/runtime/bridge'
import { Workbench } from '../../src/features/workbench/Workbench'
import type { Workbench as Controller } from '../../src/features/workbench/useWorkbench'
import type { TeamsService } from '../../src/core/teams/types'
import { emptyLibrary } from '../../src/features/workbench/model'
import '../../src/styles.css'
const params = new URLSearchParams(location.search)
const root = '/sample'
const workspace = {
  root,
  checkoutRoot: root,
  name: 'ai-infra-offer',
  branch: null,
  sha: null,
  createdAt: 0,
  lastOpenedAt: 0,
}
const sample =
  '下次 W01 D2 先练习长尾延迟的估算，再复习连接复用与缓存路由。随后学习 QKV 和显存估算。\n|12-24|路由预测|待复习|推演随机平局|12-25|\n|12-24|缓存路由|待复测|推算切换阈值|12-25|\n|12-24|首日复盘|待复习|长尾公式变式|12-25|'
const recap = `# 当前进度 · ${localDay()}

W01 D2 已完成请求调度与资源估算。W01 D3 先画请求链路，复测后学习 KV 分块。
| ${localDay()} | 连接池估算 | 独立估算出请求积压量 | 换算单位 | 12-26 |
| ${localDay()} | HTTPS 建连 | 复用判断正确，首次建连流程待复述 | 画出握手过程 | 12-26 |
| ${localDay()} | 缓存命中率 | 需要提示后才能判断切换时机 | 比较两种策略 | 12-28 |
| ${localDay()} | 单卡准入 | 独立推导理论并发上限 | 增加输出预算 | 12-26 |`
const previousDay = localDay(new Date(Date.now() - 86400000))
const mapSample = `# 当前进度 · ${localDay()}
下次 W01 D3 先重画 HTTPS 建连路径。随后学习请求调度与共享前缀。
| ${previousDay} | HTTPS 建连 | 复用判断正确，首次连接遗漏了握手 | 对比新建和复用连接的差异 | ${localDay()} |
| ${previousDay} | KV 显存估算 | 提示后算出结果 | 将 KV 头数减半后重新估算 | ${localDay()} |
| ${previousDay} | QKV 计算 | 待复述 | 解释查询向量如何影响权重 | ${localDay()} |
| ${previousDay} | 缓存路由 | 独立答对实例选择 | 改变排队时间再判断 | ${localDay()} |
| ${previousDay} | 连接池积压 | 独立答对 | 换一组流量估算 | ${localDay()} |
| ${previousDay} | 单卡理论并发 | 独立算出准入上限 | 改变预留量验证 | ${localDay()} |`
const deck = params.has('cards') ? ['首 Token 延迟', '连接池排队', '缓存感知路由'] : []
Object.assign(runtime, {
  readStudyProgress: async () =>
    params.has('map') ? mapSample : params.has('empty') ? null : params.has('recap') ? recap : sample,
  listHarnessFiles: async () => ({
    roots: [
      {
        source: 'harness',
        children: [{ name: 'cards', children: deck.map((name, i) => ({ name: i + '.md', kind: 'file', path: name })) }],
      },
    ],
  }),
  readHarnessFile: async (_: string, name: string) =>
    `---\ntitle: ${name}\nnextReview: 2024-01-01\n---\n## 问题\n两个请求分别排队 100 ms 和 300 ms，计算需要 500 ms 和 50 ms。哪一个会先返回首个 Token？\n## 提示\n分别计算总耗时。\n## 参考答案\n第二个请求只需 350 ms，第一个请求需要 600 ms。\n## 易错点\n不要忽略排队时间。`,
  writeHarnessFile: async () => {},
})
const snapshot = { state: { members: [] } }
const service = { snapshot: () => snapshot, subscribe: () => () => {} } as unknown as TeamsService
const library = emptyLibrary()
const now = Math.floor(Date.now() / 1000)
const sidebarSessions = params.has('sidebar') ? Array.from({ length: 12 }, (_, i): Thread => ({
  id: `lesson-${i}`, name: `[Day ${12 - i}] ` + 'Go 流式请求取消传播与资源回收边界、共享前缀复习'.repeat(3),
  preview: '', cwd: root, createdAt: now - 86400 * (i + 1), updatedAt: now - 3600 * (i + 1),
  recencyAt: now - 3600 * (i + 1), status: { type: 'idle' }, ephemeral: false,
})) : []
library.entries.push(...sidebarSessions.map(t => ({ id: t.id, root, member: 'demo', title: t.name, day: previousDay })))
if (params.has('cards')) library.entries.push({ root, day: '2026-12-24', title: '推理调度基础', member: 'demo', id: 'one' })

if (params.has('map'))
  library.entries.push({
    id: 'yesterday',
    routine: 'study.learn',
    root,
    day: previousDay,
    member: teacher([], 'learn').id,
    title: '[Day 2] 请求调度与资源估算',
  })
if (params.has('recap'))
  library.entries.unshift({
    id: 'study.learn',
    routine: 'study.learn',
    root,
    day: localDay(),
    member: teacher([], 'learn').id,
    title: '[Day 2] 请求调度与资源估算',
  })
const noop = () => {}
function Preview() {
  const [chat, setChat] = useState('')
  const bench = {
    library,
    sessions: new Map(sidebarSessions.map(t => [t.id, t])),
    studyRoot: root,
    setChat,
    open: setChat,
    start: async (...args: Parameters<Controller['start']>) => {
      document.body.dataset.sent = JSON.stringify(args)
      const [, agent, , title, task] = args
      const id = task?.id ?? title
      if (!library.entries.some((e) => e.id === id))
        library.entries.unshift({ root, day: localDay(), title, member: agent.id, id, routine: task?.id })
      setChat(id)
    },
  } as unknown as Controller
  const title = library.entries.find((e) => e.id === chat)?.title || '学习对话'
  const studyLabel = chat === 'study.learn' ? '学习导师' : '复习教练'
  const thread: Thread = {
    id: chat,
    provider: 'codex',
    name: title,
    preview: '',
    cwd: root,
    createdAt: 1,
    updatedAt: 1,
    recencyAt: 1,
    status: { type: 'idle' },
    ephemeral: false,
    canAcceptDirectInput: true,
  }
  const entries: ThreadItemEntry[] = [
    {
      turnId: 'turn-1',
      item: {
        id: 'u',
        type: 'userMessage',
        content: [
          {
            type: 'text',
            text: '你的角色是' + studyLabel + '。\n请依据学习计划和最近记录带我学习，一次只问一个问题。\n\n开始今天的学习。',
            text_elements: [],
          },
        ],
      },
    },
    {
      turnId: 'turn-1',
      item: {
        id: 'a',
        type: 'agentMessage',
        text: '今天先用一道小题，看看排队时间对首个 Token 延迟的影响。\n\n同一个请求可以发给两台机器。\n\n- A 还要排队 100 ms，计算需要 500 ms。\n- B 还要排队 300 ms，计算只需 50 ms。\n\n**哪台机器会先返回首个 Token？** 试着写出你的计算过程。',
        phase: 'final_answer',
      },
    },
  ]
  const turns: Turn[] = [
    {
      id: 'turn-1',
      items: entries.map((e) => e.item),
      status: 'completed',
      startedAt: 1,
      completedAt: 2,
      durationMs: 1,
      error: null,
    },
  ]

  return (
    <div
      className="app-shell"
      data-theme={params.get('theme') || 'dark'}
      data-interface-mode="team"
      data-work-chat={!!chat || undefined}
      style={{ '--h-navigation-font-offset': `${Number(params.get('font') || 13) - 13}px` } as CSSProperties}
    >
      <div className="native-team-surface">
        <Workbench
          service={service}
          initialWorkspace={root}
          workspaces={[workspace]}
          onSettings={noop}
          onSwitchView={noop}
          bench={bench}
          sidebarWidth={Number(params.get('width') || 284)}
          visible={!chat}
          chatId={chat || undefined}
        />
      </div>
      {chat && (
        <main className="main-pane">
          <div className="notification-conversation">
            <ConversationHeader
              study={{ title, onBack: () => setChat('') }}
              thread={thread}
              workspace={workspace}
              gitContextResolved
              archived={false}
              isWorking={false}
              pinned={false}
              workspaceChanging={false}
              canChangeWorkspace
              onRename={noop}
              onArchive={noop}
              onUnarchive={noop}
              onTogglePinned={noop}
              onChooseWorkspace={noop}
              onOpenThread={noop}
            />

            <ConversationView
              studyLabel={studyLabel}
              threadId={thread.id}
              provider="codex"
              items={entries}
              turns={turns}
              cwd={thread.cwd}
              approvals={[]}
              workspace={workspace}
              workspaces={[workspace]}
              workspaceChanging={false}
              initialScrollTop={0}
              scrollToLatestRequest={0}
              hasOlderTurns={false}
              loadingOlderTurns={false}
              onAnswerApproval={noop}
              onLoadOlderTurns={noop}
              onScrollPosition={noop}
              onWorkspaceChange={noop}
              onChooseWorkspace={noop}
              rawMode={false}
              working={false}
              workingTurnId={null}
              workingStartedAt={null}
              onRawModeToggle={noop}
            />
            <div className="input-column">
              <Composer
                studyLabel={studyLabel}
                threadId={thread.id}
                provider="codex"
                disabled={false}
                working={false}
                foreignActive={false}
                busy={false}
                contextUsage={null}
                workspaceRoot={thread.cwd}
                sendShortcut="mod-enter"
                focusRequest={0}
                autoFocus={false}
                models={[]}
                settings={{
                  model: 'gpt-5.5',
                  effort: 'high',
                  serviceTier: null,
                  approvalPolicy: 'on-request',
                  approvalsReviewer: 'user',
                  sandboxMode: 'read-only',
                }}
                claudeModels={[]}
                claudeSettings={{
                  model: 'gpt-5.5',
                  modelDisplayName: '示例模型',
                  effort: 'high',
                  permissionMode: 'bypassPermissions',
                }}
                rawMode={false}
                followUpMode="interject"
                onSettingsChange={noop}
                onClaudeSettingsChange={noop}
                onFollowUpModeChange={noop}
                onCommand={noop}
                onStop={noop}
                onSend={async () => {}}
              />
            </div>
          </div>
        </main>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<Preview />)
