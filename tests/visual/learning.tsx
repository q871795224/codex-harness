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
const deck = params.has('cards') ? ['首 Token 延迟', '连接池排队', '缓存感知路由'] : []
Object.assign(runtime, {
  readStudyProgress: async () => (params.has('empty') ? null : sample),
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
if (params.has('cards')) library.entries.push({ root, day: '2026-12-24', title: '推理调度基础', member: 'demo', id: 'one' })
const bench = {
  library,
  studyRoot: root,
  start: async (...args: unknown[]) => {
    document.body.dataset.sent = JSON.stringify(args)
  },
} as unknown as Controller
createRoot(document.getElementById('root')!).render(
  <div className="app-shell" data-theme={params.get('theme') || 'dark'} data-interface-mode="team">
    <div className="native-team-surface">
      <Workbench service={service} initialWorkspace={root} workspaces={[workspace]} onSettings={() => {}} bench={bench} />
    </div>
  </div>,
)
