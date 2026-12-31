import { dailyTitle, progress, teacher, lesson } from './learning'
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { runtime } from '../../core/runtime/bridge'
import type { AgentMember, TeamsService } from '../../core/teams/types'
import { Workbench } from './Workbench'
import { useWorkbench } from './useWorkbench'
import { emptyLibrary, localDay, matchingEntry, type Entry, type Routine } from './model'
import { parseCard, rate } from './cards'

vi.mock('../markdown/Markdown', () => ({ Markdown: ({ text }: { text: string }) => <p>{text}</p> }))
vi.mock('../../core/runtime/bridge', () => ({
  runtime: {
    getAppState: vi.fn(async () => null),
    setAppState: vi.fn(async () => {}),
    readStudyProgress: vi.fn(async () => null),
    listHarnessFiles: vi.fn(),
    readHarnessFile: vi.fn(),
    writeHarnessFile: vi.fn(),
  },
}))
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.mocked(runtime.readStudyProgress).mockReset()
  vi.mocked(runtime.getAppState).mockReset()
})
const task: Routine = { id: 't', root: '/repo', member: 'a', policy: 'daily', name: '学习', prompt: '开始今天的学习' }
const agent: AgentMember = {
  id: 'a',
  name: '复习教练',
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
  expect(harness.createThread).toHaveBeenCalledWith('codex', '/checkout', false, agent, { yolo: true })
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
  fireEvent.click(await screen.findByText('开始翻卡'))
  expect(runtime.listHarnessFiles).toHaveBeenCalledWith('/checkout', [], 32768)
  expect(screen.queryByText('答案文字')).toBeNull()
  fireEvent.click(screen.getByText('给点提示'))
  expect(screen.getByText('提示文字')).toBeTruthy()
  fireEvent.change(screen.getByPlaceholderText(/先试着回答/), { target: { value: '我的答案' } })
  fireEvent.click(screen.getByText('请教练批改'))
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
  const { result } = renderHook(() =>
    useWorkbench(harness as unknown as Parameters<typeof useWorkbench>[0], service, vi.fn()),
  )
  await waitFor(() => expect(result.current.busy).toBe(false))
  vi.mocked(runtime.getAppState).mockResolvedValueOnce(JSON.stringify({ root: '/repo' }))
  await act(async () => {
    settingsSaved('study')
  })
  expect(result.current.studyRoot).toBe('/repo')
  expect(harness.createThread).not.toHaveBeenCalled()
})

it('reads lesson and recent exercises from the journal without assuming the current date', () => {
  const note = progress(
    '# 进度\n\nW01 D1 已完成。下次 W01 D2 先做长尾公式变式。随后按第一周计划学习 QKV 和显存估算。\n| 12-24 | [路由](notes.md) | 待补 | 推算阈值 | 12-25 |',
  )
  expect(note).toMatchObject({
    day: '第 1 周 · 第 2 天',
    number: 2,
    topic: 'QKV 和显存估算',
    summary: '先做长尾公式变式',
    topics: [{ name: '路由', prompt: '推算阈值' }],
  })
  expect(progress(null).topics).toEqual([])
})
it('launches built-in daily lessons without a task or member setup and keeps the two conversations distinct', async () => {
  vi.mocked(runtime.listHarnessFiles).mockResolvedValue({ roots: [], cwd: '/checkout', projectRoot: null })
  const empty = { state: { members: [] } }
  const fallbackService = { ...service, snapshot: () => empty } as unknown as TeamsService
  const bench = { library: emptyLibrary(), studyRoot: '/repo', start: vi.fn() } as unknown as ReturnType<typeof useWorkbench>
  const learn = teacher([], 'learn')
  const review = teacher([], 'review')
  const view = render(
    <Workbench
      bench={bench}
      service={fallbackService}
      initialWorkspace={null}
      workspaces={[workspace]}
      onSettings={vi.fn()}
    />,
  )
  expect(screen.queryByText(/我的任务|新建 Agent|聊天工作区/)).toBeNull()
  expect(bench.start).not.toHaveBeenCalled()
  expect(await screen.findByText('从笔记生成卡片')).toBeTruthy()
  fireEvent.click(screen.getByText('开始学习'))
  fireEvent.click(screen.getByText('开始复习'))
  expect(bench.start).toHaveBeenCalledWith('/repo', learn, expect.any(String), '今日学习', lesson('learn', '/repo', learn), { cards: [] })
  expect(bench.start).toHaveBeenCalledWith(
    '/repo',
    review,
    expect.any(String),
    '今日复习',
    lesson('review', '/repo', review),
    { cards: [] },
  )
  view.unmount()
})

it('uses the shared sidebar row and the conversation activity time rather than the lesson date', async () => {
  const library = emptyLibrary()
  library.entries = [{ id: 'lesson', day: '2026-01-01', title: '旧标题', root: '/repo', member: 'a' }]
  const title = '[Day 4] Go 流式请求取消传播与资源回收边界'.repeat(3)
  const bench = {
    library, studyRoot: '/repo', open: vi.fn(),
    names: new Map([['lesson', title]]),
    sessions: new Map([['lesson', { recencyAt: Date.now() / 1000 - 3600, updatedAt: 1 }]]),
  } as unknown as ReturnType<typeof useWorkbench>
  render(<Workbench bench={bench} service={service} initialWorkspace="/repo" workspaces={[workspace]} onSettings={vi.fn()} />)
  const row = screen.getByTitle(title)
  expect(row.querySelector('.thread-row-title')?.textContent).toContain('…')
  expect(row.querySelector('time')?.textContent).toBe('1 小时')
  fireEvent.click(row)
  expect(bench.open).toHaveBeenCalledWith('lesson')
})

it('lets a new learner bind a local directory directly and never silently opens an unrelated workspace', async () => {
  const bench = {
    library: emptyLibrary(),
    studyRoot: '/missing',
    bind: vi.fn(),
    chooseFolder: vi.fn(),
    start: vi.fn(),
  } as unknown as ReturnType<typeof useWorkbench>
  render(
    <Workbench bench={bench} service={service} initialWorkspace="/repo" workspaces={[workspace]} onSettings={vi.fn()} />,
  )
  expect(screen.queryByText('开始学习')).toBeNull()
  expect(runtime.readStudyProgress).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('进入学习空间'))
  expect(bench.bind).toHaveBeenCalledWith('/repo')
  expect(bench.start).not.toHaveBeenCalled()
})

it('keeps learning navigation and highlights an older chat while switching between sessions', async () => {
  const library = emptyLibrary()
  library.entries = Array.from({ length: 10 }, (_, i) => ({
    id: String(i),
    day: '2026-12-25',
    title: '练习 ' + i,
    root: '/repo',
    member: 'a',
  }))
  const bench = { library, studyRoot: '/repo', setChat: vi.fn(), open: vi.fn() } as unknown as ReturnType<
    typeof useWorkbench
  >
  const view = (chatId?: string) => (
    <Workbench
      bench={bench}
      service={service}
      initialWorkspace="/repo"
      workspaces={[workspace]}
      onSettings={vi.fn()}
      chatId={chatId}
      visible={!chatId}
    />
  )
  const { rerender, container } = render(view('9'))
  const navigation = screen.getByRole('navigation', { name: '学习导航' })
  expect(screen.queryByRole('main')).toBeNull()
  expect(navigation.querySelectorAll('[aria-current="page"]')).toHaveLength(1)
  expect(navigation.querySelector('[aria-current="page"]')?.textContent).toContain('练习 9')
  fireEvent.click(screen.getByTitle('练习 0'))
  expect(bench.open).toHaveBeenCalledWith('0')
  rerender(view('0'))
  expect(container.querySelector('nav')).toBe(navigation)
  expect(screen.getByTitle('练习 0').getAttribute('aria-current')).toBe('page')
  fireEvent.click(screen.getByRole('button', { name: '学习记录' }))
  expect(bench.setChat).toHaveBeenCalledWith('')
  rerender(view())
  expect(navigation.querySelector('[aria-current="page"]')?.textContent).toBe('学习记录')
  expect(await screen.findByRole('main')).toBeTruthy()
})

it('selects a recent session before history arrives and returns to the page on failure', async () => {
  let fail!: (error: Error) => void
  const pending = new Promise<void>((_, reject) => {
    fail = reject
  })
  const harness = { openThread: () => pending }
  const { result } = renderHook(() =>
    useWorkbench(harness as unknown as Parameters<typeof useWorkbench>[0], service, vi.fn()),
  )
  await waitFor(() => expect(result.current.busy).toBe(false))
  act(() => {
    void result.current.open('lesson')
  })
  expect(result.current.chat).toBe('lesson')
  await act(async () => {
    fail(new Error('历史读取失败'))
  })
  expect(result.current.chat).toBe('')
  expect(result.current.error).toContain('历史读取失败')
})

const endOfDay = (today: string) => `# 当前进度 · ${today}

W01 D2 已完成容量估算。W01 D3 先画数据流，复测后学习缓存分块。另有实验待补。
| 10-01 | 旧题 | 待补 | 估算 | 10-02 |
| ${today} | [容量](day02.md) | 提示后完成 | 换个单位重新算 | 10-04 |`

it('distinguishes the completed lesson from the next topic across a break', () => {
  const text = endOfDay('2026-10-03')
  const today = progress(text, '2026-10-03')
  expect(today.finished).toMatchObject({ number: 2, title: '容量估算' })
  expect(today.finished?.rows.map((r) => r.name)).toEqual(['容量'])
  expect(today.summary).toBe('先画数据流')
  const next = progress(text, '2026-10-06')
  expect(next.finished).toBeUndefined()
  const learn = lesson('learn', '/repo', agent)
  const review = lesson('review', '/repo', agent)
  expect(dailyTitle(learn, [], '2026-10-06', next)).toBe('[Day 3] 缓存分块')
  expect(dailyTitle(review, [], '2026-10-03', today)).toBe('[Day 2] 闭卷复习')
  expect(progress('W02 D1 已完成练习。').finished).toBeUndefined()
  expect(progress('下次 W02 D1 先做练习。').number).toBe(8)
  const row = { id: 'x', day: '2026-10-01', root: '/repo', member: 'a', title: '课程', routine: learn.id }
  expect(
    dailyTitle(
      learn,
      [row, row, { ...row, failed: true, day: '2026-10-02' }, { ...row, day: '2026-10-03', root: '/other' }],
      '2026-10-06',
      progress(null),
    ),
  ).toBe('[Day 2] 今日学习')
})

it('takes the lesson day and first step from the scheduled topic after historical progress', () => {
  const note = progress(`# 当前进度 · 2026-10-03

W01 D2 已完成容量估算。W01 D3 三题已复测，已独立画对共享块表。W01 D4 先复测预测位置，按到期情况复习后学习 Go 流式请求取消传播。W01 D1 独立运行实验待补。`, '2026-10-04')
  expect(note).toMatchObject({
    number: 4,
    day: '第 1 周 · 第 4 天',
    topic: 'Go 流式请求取消传播',
    summary: '先复测预测位置',
  })
  expect(note.finished).toBeUndefined()
  expect(dailyTitle(lesson('learn', '/repo', agent), [], '2026-10-04', note))
    .toBe('[Day 4] Go 流式请求取消传播')
  expect(dailyTitle(lesson('review', '/repo', agent), [], '2026-10-04', note))
    .toBe('[Day 4] 闭卷复习')
})

it('names a newly submitted lesson exactly once and leaves manual titles alone on resume', async () => {
  vi.mocked(runtime.readStudyProgress).mockResolvedValueOnce('下次 W02 D1 先画图。随后学习流水线。')
  const harness = {
    workspaces: [workspace],
    createThread: vi.fn(async () => 'lesson'),
    sendMessage: vi.fn(),
    renameThread: vi.fn(),
    openThread: vi.fn(),
  }
  const { result } = renderHook(() =>
    useWorkbench(harness as unknown as Parameters<typeof useWorkbench>[0], service, vi.fn()),
  )
  await waitFor(() => expect(result.current.busy).toBe(false))
  const course = lesson('learn', '/repo', agent)
  const start = () => result.current.start('/repo', agent, course.prompt, course.name, course)
  await act(start)
  expect(harness.sendMessage).toHaveBeenCalledWith(expect.any(Array), 'queue', [], '', 'lesson')
  expect(harness.renameThread).toHaveBeenCalledWith('lesson', '[Day 8] 流水线')
  expect(result.current.library.entries[0].title).toBe('[Day 8] 流水线')
  await act(start)
  expect(harness.renameThread).toHaveBeenCalledOnce()
  expect(harness.openThread).toHaveBeenCalledWith('lesson')
})

it('opens the completed conversation without sending and practices only a selected journal entry', async () => {
  const day = localDay()
  vi.mocked(runtime.readStudyProgress).mockResolvedValueOnce(endOfDay(day))
  vi.mocked(runtime.listHarnessFiles).mockResolvedValue({ roots: [], cwd: '/checkout', projectRoot: null })
  const library = emptyLibrary()
  library.entries.push({
    id: 'learn',
    day,
    root: '/repo',
    routine: 'study.learn',
    member: teacher([], 'learn').id,
    title: '今日学习',
  })
  const bench = { library, studyRoot: '/repo', start: vi.fn(), open: vi.fn() } as unknown as ReturnType<typeof useWorkbench>
  render(<Workbench bench={bench} service={service} initialWorkspace={null} workspaces={[workspace]} onSettings={vi.fn()} />)
  fireEvent.click(await screen.findByText('回看今日对话'))
  expect(bench.open).toHaveBeenCalledWith('learn')
  expect(bench.start).not.toHaveBeenCalled()
  expect(screen.queryByText('继续学习')).toBeNull()
  fireEvent.click(screen.getByText('提示后完成'))
  expect(bench.start).toHaveBeenCalledWith(
    '/repo',
    agent,
    expect.stringContaining('闭卷变式'),
    '专项练习 · 容量',
    undefined,
    [{ name: '容量', prompt: '换个单位重新算' }],
  )
})

function renderStudy(journal: string, entries: Entry[] = [], chatId?: string) {
  vi.mocked(runtime.getAppState).mockImplementation(async (key) => key === 'agentWorkbench.v1'
    ? JSON.stringify({ ...emptyLibrary(), entries, learning: ['/repo'] }) : null)
  vi.mocked(runtime.readStudyProgress).mockResolvedValue(journal)
  vi.mocked(runtime.listHarnessFiles).mockResolvedValue({ roots: [], cwd: '/checkout', projectRoot: null })
  let next = 0
  const harness = {
    workspaces: [workspace],
    createThread: vi.fn(async () => 'new-' + ++next),
    sendMessage: vi.fn(),
    renameThread: vi.fn(),
    openThread: vi.fn(),
  }
  function Page() {
    const bench = useWorkbench(harness as unknown as Parameters<typeof useWorkbench>[0], service, vi.fn())
    return <Workbench bench={bench} service={service} initialWorkspace={null} workspaces={[workspace]}
      chatId={chatId} visible={!chatId} onSettings={vi.fn()} />
  }
  const view = render(<Page />)
  const message = (index = 0) => harness.sendMessage.mock.calls[index][0][0].text as string
  const questions = () => JSON.parse(message().split('\n').find((line) => line.startsWith('[{"题号"'))!)
  return { ...view, harness, message, questions }
}

it.each(['开始学习', '开始复习'])('sends due topics and their evidence on %s', async (button) => {
  const day = localDay()
  const due = ['排序', '分片', '吞吐量', '排队']
    .map((name) => `| ${day} | ${name} | 待补 | 换个场景练习 | ${day} |`)
    .join('\n')
  const { harness, questions, message } = renderStudy(due)
  await screen.findByText('查看全部待复习 · 4')
  fireEvent.click(screen.getByText(button))
  await waitFor(() => expect(harness.renameThread).toHaveBeenCalledOnce())
  expect(questions()).toEqual(['排序', '分片', '吞吐量'].map((name, i) =>
    ({ 题号: i + 1, 知识点: name, 考点: '换个场景练习' })))
  fireEvent.click(screen.getByText('排序'))
  expect(screen.getByRole('heading', { name: '知识掌握' })).toBeTruthy()
  fireEvent.click(screen.getByText('立即复测'))
  await waitFor(() => expect(harness.sendMessage).toHaveBeenCalledTimes(2))
  expect(message(1)).toContain('换个场景练习')
  expect(message(1)).not.toContain('分片')
  fireEvent.change(screen.getByLabelText('搜索知识点'), { target: { value: '排队' } })
  expect(screen.getByText('排队')).toBeTruthy()
  expect(screen.queryByText('排序')).toBeNull()
})

it('stores a bounded grade after an answered turn and resumes the original daily conversation', async () => {
  const harness = {
    workspaces: [workspace],
    createThread: vi.fn(async () => 'lesson'),
    sendMessage: vi.fn(),
    renameThread: vi.fn(),
    openThread: vi.fn(),
  }
  const { result, rerender } = renderHook(
    (details: unknown) =>
      useWorkbench({ ...harness, details } as unknown as Parameters<typeof useWorkbench>[0], service, vi.fn()),
    { initialProps: {} },
  )
  await waitFor(() => expect(result.current.busy).toBe(false))
  const course = lesson('learn', '/repo', agent)
  const run = () =>
    result.current.start('/repo', agent, course.prompt, course.name, course, [{ name: '变量', prompt: '换个数字' }])
  await act(run)
  expect(harness.sendMessage.mock.calls[0][0][0].text).toContain('换个数字')
  rerender({
    lesson: {
      turns: [{ id: 'x', status: 'completed' }],
      items: [
        { turnId: 'x', item: { type: 'userMessage', content: [{ type: 'text', text: 'private answer' }] } },
        { turnId: 'x', item: { type: 'agentMessage', text: 'private feedback\n复测 1 · 待加强' } },
      ],
    },
  })
  await waitFor(() => expect(result.current.library.entries[0].quiz?.[0].result?.grade).toBe('待加强'))
  expect(JSON.stringify(vi.mocked(runtime.setAppState).mock.calls)).not.toMatch(/private|换个数字/)
  await act(run)
  expect(harness.sendMessage).toHaveBeenCalledOnce()
  expect(harness.openThread).toHaveBeenCalledWith('lesson')
})

const continuation = `# 当前进度 · 2026-12-29
W01 D2 已完成旧内容。下次先补 D6，再进 D7。

## 课程表
| 课程 | 标题 | 状态 | 接续安排 | 优先复习 |
|---|---|---|---|---|
| W01 D5 | 探针 | 已学 | | |
| W01 D6 | 排队与执行时间、P99 | 续学 | 补 Q07 再跑三组实验 | P99 排名变式、上线判断 |
| W01 D7 | 模拟面试 | 待学 | | |`

it('keeps a continued lesson across dates until the course marker moves', () => {
  const note = progress(continuation, '2026-12-31')
  expect(note).toMatchObject({ number: 6, topic: '排队与执行时间、P99（续）', summary: '补 Q07 再跑三组实验' })
  expect(note.course?.priority).toEqual(['P99 排名变式', '上线判断'])
  expect(progress(continuation, '2026-12-29').finished).toBeUndefined()
  expect(progress(continuation.replace('续学', '已学').replace('待学', '当前'), '2027-01-01'))
    .toMatchObject({ number: 7, topic: '模拟面试' })
  expect(progress(continuation.split('##')[0], '2026-12-30').summary).toBe('先补 D6，再进 D7。')
})

it('sends the course handoff and selected questions without the old recap', async () => {
  vi.mocked(runtime.readStudyProgress).mockResolvedValueOnce(continuation)
  const harness = {
    workspaces: [workspace],
    createThread: vi.fn(async () => 'lesson'),
    sendMessage: vi.fn(),
    renameThread: vi.fn(),
  }
  const { result } = renderHook(() =>
    useWorkbench(harness as unknown as Parameters<typeof useWorkbench>[0], service, vi.fn()),
  )
  await waitFor(() => expect(result.current.busy).toBe(false))
  const course = lesson('learn', '/repo', agent)
  await act(() => result.current.start('/repo', agent, course.prompt, course.name, course, [
    { name: 'P99 排名', prompt: '复测边界' }, { name: '上线判断', prompt: '换超时预算' },
  ]))
  expect(harness.renameThread).toHaveBeenCalledWith('lesson', '[Day 6] 排队与执行时间、P99（续）')
  const text = harness.sendMessage.mock.calls[0][0][0].text
  expect(text).toContain('补 Q07 再跑三组实验')
  expect(text).toContain('换超时预算')
  expect(text).toContain('第一个未完成环节')
  expect(text).not.toMatch(/旧内容|只覆盖下列清单/)
})

it.each(['开始学习', '开始复习'])('uses the scheduled priority list on %s', async (button) => {
  const day = localDay()
  const rows = ['旧题', '其他', '上线判断', 'P99 排名变式']
    .map((name) => `| ${day} | ${name} | 待补 | 换场景 | ${day} |`)
  const { harness, questions, message } = renderStudy([continuation, ...rows].join('\n'))
  await screen.findByText('查看全部待复习 · 4')
  expect(screen.getByText('排队与执行时间、P99（续）')).toBeTruthy()
  expect(screen.getByText('补 Q07 再跑三组实验')).toBeTruthy()
  fireEvent.click(screen.getByText(button))
  await waitFor(() => expect(harness.renameThread).toHaveBeenCalledOnce())
  expect(message()).toContain('同一条消息中一次发齐')
  expect(message()).toContain('只评价本轮实际作答')
  expect(message()).not.toMatch(/一次只问一道|逐题出|每次只评价|完成后再进入下一课/)
  if (button === '开始学习') expect(message()).toContain('不自动进入下一课')
  expect(questions().map((q: { 知识点: string }) => q.知识点)).toEqual(['P99 排名', '上线判断', '旧题'])
})

const daySeven: Entry = {
  id: 'old', root: '/repo', day: localDay(), member: teacher([], 'learn').id,
  title: '[Day 7] 面试', routine: 'study.learn', quiz: [{ name: '旧题' }],
}
const dayEight = `# 进度 · ${localDay()}
W01 D7 已学。

## 课程表
| W01 D7 | 面试 | 已学 | | |
| W02 D1 | 并发 | 当前 | 测队列增长 | 容量、网关、扩容 |

## 记录
${['旧题', '容量', '网关', '扩容'].map((name) => `| ${localDay()} | ${name} | 待补 | 测${name} | ${localDay()} |`).join('\n')}`

it('opens the new course with its own quiz, then resumes the newest session without sending again', async () => {
  const { harness, questions, message } = renderStudy(dayEight, [daySeven])
  await screen.findByText('测队列增长')
  expect(screen.queryByText('继续学习')).toBeNull()
  fireEvent.click(screen.getByText('开始学习'))
  await waitFor(() => expect(harness.renameThread).toHaveBeenCalledWith('new-1', '[Day 8] 并发'))
  expect(harness.openThread).not.toHaveBeenCalled()
  expect(message()).toContain('测队列增长')
  expect(questions().map((q: { 知识点: string }) => q.知识点)).toEqual(['容量', '网关', '扩容'])
  fireEvent.click(screen.getByText('新开学习会话'))
  await waitFor(() => expect(harness.renameThread).toHaveBeenCalledWith('new-2', '[Day 8] 并发 · 对话 2'))
  fireEvent.click(screen.getByText('继续学习'))
  await waitFor(() => expect(harness.openThread).toHaveBeenCalledWith('new-2'))
  expect(harness.sendMessage).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByTitle(daySeven.title))
  await waitFor(() => expect(harness.openThread).toHaveBeenCalledWith('old'))
})

it('rechecks the course on click even when the displayed page is stale', async () => {
  const { harness, message } = renderStudy(dayEight.replace('D1 | 并发 | 当前', 'D1 | 并发 | 待学')
    .replace('面试 | 已学', '面试 | 当前'), [daySeven])
  const button = await screen.findByText('继续学习')
  vi.mocked(runtime.readStudyProgress).mockResolvedValue(dayEight)
  fireEvent.click(button)
  await waitFor(() => expect(harness.renameThread).toHaveBeenCalledWith('new-1', '[Day 8] 并发'))
  expect(message()).not.toContain('旧题')
})

it('creates from the chat sidebar with just unfinished questions and keeps grades on their original entries', async () => {
  const previous: Entry = { ...daySeven, title: '改过的标题', courseNumber: 8, quiz: [
    { name: '容量', result: { day: localDay(), grade: '待加强' } }, { name: '网关' }, { name: '扩容' },
  ] }
  const { harness, questions } = renderStudy(dayEight, [previous], previous.id)
  const button = await screen.findByRole('button', { name: '新开学习会话' })
  fireEvent.click(button)
  fireEvent.click(button)
  await waitFor(() => expect(harness.renameThread).toHaveBeenCalledOnce())
  expect(questions()).toEqual([
    { 题号: 1, 知识点: '网关', 考点: '测网关' },
    { 题号: 2, 知识点: '扩容', 考点: '测扩容' },
  ])
  const saved = JSON.parse(vi.mocked(runtime.setAppState).mock.calls.at(-1)![1])
  expect(saved.entries[0]).toMatchObject({ courseNumber: 8, quiz: [{ name: '网关' }, { name: '扩容' }] })
  expect(saved.entries[1]).toEqual(previous)
})

it('separates the completed recap from the next scheduled lesson and respects the daily review limit', async () => {
  const previous: Entry = { ...daySeven, quiz: ['甲', '乙', '丙'].map(name =>
    ({ name, result: { day: localDay(), grade: '独立答对' } })) }
  const { harness, message } = renderStudy(dayEight.replace('已学。', '已完成面试。'), [previous])
  fireEvent.click(await screen.findByText('回看今日对话'))
  await waitFor(() => expect(harness.openThread).toHaveBeenCalledWith('old'))
  fireEvent.click(screen.getByText('开始 Day 8'))
  await waitFor(() => expect(harness.renameThread).toHaveBeenCalledWith('new-1', '[Day 8] 并发'))
  expect(message()).toContain('今天的复习已完成')
  expect(message()).toContain('下一课留到下一个学习日')
  expect(message()).not.toContain('题号')
  expect(message()).toContain('测队列增长')
})

it('resumes legacy same-course sessions but does not fall back to them on a journal read error', async () => {
  const { harness } = renderStudy(dayEight, [{ ...daySeven, title: '[Day 8] 原标题' }])
  const button = await screen.findByText('继续学习')
  vi.mocked(runtime.readStudyProgress).mockRejectedValueOnce(new Error('课程表读取失败'))
  fireEvent.click(button)
  await screen.findByText(/课程表读取失败/)
  expect(harness.openThread).not.toHaveBeenCalled()
  expect(harness.createThread).not.toHaveBeenCalled()
  fireEvent.click(button)
  await waitFor(() => expect(harness.openThread).toHaveBeenCalledWith('old'))
  expect(harness.sendMessage).not.toHaveBeenCalled()
})
