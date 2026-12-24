// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { runtime } from '../../core/runtime/bridge'
import type { AgentMember, TeamsService } from '../../core/teams/types'
import { Workbench } from './Workbench'
import { useWorkbench } from './useWorkbench'
import { emptyLibrary, matchingEntry, type Routine } from './model'
import { parseCard, rate } from './cards'

vi.mock('../markdown/Markdown', () => ({ Markdown: ({ text }: { text: string }) => <p>{text}</p> }))
vi.mock('../../core/runtime/bridge', () => ({
  runtime: {
    getAppState: vi.fn(async () => null),
    setAppState: vi.fn(async () => {}),
    listHarnessFiles: vi.fn(),
    readHarnessFile: vi.fn(),
    writeHarnessFile: vi.fn(),
  },
}))
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})
const task: Routine = { id: 't', root: '/repo', member: 'a', policy: 'daily', name: '学习', prompt: '开始今天的学习' }
const agent: AgentMember = {
  id: 'a',
  name: '复习',
  provider: 'codex',
  model: '',
  effort: '',
  instructions: '考核',
  description: '',
  skills: [],
  access: 'read-only',
  archived: false,
}
const workspace = {
  root: '/repo',
  checkoutRoot: '/checkout',
  name: '学习区',
  branch: null,
  sha: null,
  createdAt: 0,
  lastOpenedAt: 0,
}
const snapshot = { state: { members: [agent] } }
const service = {
  readMemory: vi.fn(async () => ({ content: '测试记忆' })),
  snapshot: () => snapshot,
  subscribe: () => () => {},
} as unknown as TeamsService
const source =
  '---\ntitle: 长尾\nnextReview: 2001-01-01\n---\n## 问题\n如何计算？\n## 提示\n提示文字\n## 参考答案\n答案文字\n## 易错点\n单位\n'
it('isolates the local day, workspace, agent and task and supports explicit reuse or fresh', () => {
  const entry = { id: 'chat', root: '/repo', member: 'a', title: '学习', day: '2026-12-24', routine: 't' }
  expect(matchingEntry([entry], task, entry.day)).toBe(entry)
  expect(matchingEntry([entry], task, '2026-12-25')).toBeUndefined()
  expect(matchingEntry([entry], { ...task, policy: 'reuse' }, '2026-12-25')).toBe(entry)
  for (const override of [{ root: '/other' }, { member: 'b' }, { routine: 'different' }, { failed: true }])
    expect(matchingEntry([{ ...entry, ...override }], task, entry.day)).toBeUndefined()
  expect(matchingEntry([entry], { ...task, policy: 'fresh' }, entry.day)).toBeUndefined()
})
it('keeps card content, earlier reviews and line endings through year rollover', () => {
  const old = source.replaceAll('\n', '\r\n')
  const first = rate(parseCard('one', old), '独立掌握', new Date(2026, 11, 30, 23))
  const card = parseCard('one', first)
  expect(card.due).toBe('2027-01-03')
  expect(first).toContain('## 参考答案\r\n答案文字')
  expect(parseCard('one', rate(card, '没掌握')).history).toContain('独立掌握')
  expect(() => parseCard('two', source.replace('2001-01-01', '2025-02-29'))).toThrow()
})
it('starts once on click, scopes memory, stores no chat text, then resumes without sending', async () => {
  const harness = {
    createThread: vi.fn(async () => 'id'),
    sendMessage: vi.fn(),
    openThread: vi.fn(),
    workspaces: [workspace],
  }
  const { result } = renderHook(() =>
    useWorkbench(harness as unknown as Parameters<typeof useWorkbench>[0], service, vi.fn()),
  )
  await waitFor(() => expect(result.current.busy).toBe(false))
  expect(harness.createThread).not.toHaveBeenCalled()
  const run = () => result.current.start(task.root, agent, 'private answer', task.name, task)
  await act(async () => {
    await Promise.all([run(), run()])
  })
  expect(harness.createThread).toHaveBeenCalledWith('codex', '/checkout', false, agent)
  expect(service.readMemory).toHaveBeenCalledWith('a', '/checkout')
  expect(harness.sendMessage.mock.calls[0]).toEqual([
    [expect.objectContaining({ text: expect.stringContaining('测试记忆') })],
    'queue',
    [],
    task.name,
    'id',
  ])
  expect(JSON.stringify(vi.mocked(runtime.setAppState).mock.calls)).not.toContain('private answer')
  expect(result.current.owned.has('id')).toBe(true)
  await act(run)
  expect(harness.openThread).toHaveBeenCalledWith('id')
  expect(harness.sendMessage).toHaveBeenCalledTimes(1)
})
it('keeps the answer hidden, enables optional assessment and writes a rating only on self evaluation', async () => {
  vi.mocked(runtime.listHarnessFiles).mockResolvedValue({
    roots: [{ source: 'harness', children: [{ name: 'cards', children: [{ kind: 'file', name: 'one.md', path: 'one' }] }] }],
  } as unknown as Awaited<ReturnType<typeof runtime.listHarnessFiles>>)
  vi.mocked(runtime.readHarnessFile).mockResolvedValue(source)
  vi.mocked(runtime.writeHarnessFile).mockResolvedValue()
  const bench = { library: emptyLibrary(), studyRoot: '/repo', start: vi.fn() } as unknown as ReturnType<typeof useWorkbench>
  render(
    <Workbench
      bench={bench}
      service={service}
      initialWorkspace="/other"
      workspaces={[{ ...workspace, root: '/other', checkoutRoot: '/other' }, workspace]}
      onSettings={vi.fn()}
    />,
  )
  expect(screen.queryByText('启用学习')).toBeNull()
  expect(screen.queryByText('团队协作')).toBeNull()
  expect(screen.queryByRole('combobox')).toBeNull()
  fireEvent.click(screen.getByText('学习'))
  fireEvent.click(await screen.findByText('开始复习'))
  expect(runtime.listHarnessFiles).toHaveBeenCalledWith('/checkout', [], 32768)
  expect(screen.queryByText('答案文字')).toBeNull()
  fireEvent.click(screen.getByText('给点提示'))
  expect(screen.getByText('提示文字')).toBeTruthy()
  fireEvent.change(screen.getByPlaceholderText(/先试着回答/), { target: { value: '我的答案' } })
  fireEvent.click(screen.getByText('提交给 Agent 考核'))
  expect(bench.start).toHaveBeenCalledWith('/repo', agent, expect.stringContaining('我的答案'), '复习 · 长尾')
  fireEvent.click(screen.getByText('查看答案'))
  expect(screen.getByText('答案文字')).toBeTruthy()
  expect(runtime.writeHarnessFile).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(/独立掌握/))
  expect(await screen.findByText('今日已无到期卡片。')).toBeTruthy()
  expect(runtime.writeHarnessFile).toHaveBeenCalledWith(
    '/checkout',
    'one',
    expect.stringContaining('独立掌握'),
    [],
    'codex',
    source,
  )
})

it('reloads the pinned workspace after a management update without starting a chat', async () => {
  const { settingsSaved } = await import('../../core/runtime/settingsEvents')
  const harness = { workspaces: [workspace], createThread: vi.fn() }
  const { result } = renderHook(() => useWorkbench(harness as unknown as Parameters<typeof useWorkbench>[0], service, vi.fn()))
  await waitFor(() => expect(result.current.busy).toBe(false))
  vi.mocked(runtime.getAppState).mockResolvedValueOnce(JSON.stringify({ root: '/repo' }))
  await act(async () => { settingsSaved('study') })
  expect(result.current.studyRoot).toBe('/repo')
  expect(harness.createThread).not.toHaveBeenCalled()
})
