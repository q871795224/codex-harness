// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { runtime } from '../../core/runtime/bridge'
import { superbotTranscript } from '../../core/superbot/transcript'
import type { SuperbotSnapshot } from '../../core/superbot/types'
import { ConversationView } from './ConversationView'
import { writeClipboard } from '../markdown/clipboard'

vi.mock('../markdown/clipboard', () => ({
  writeClipboard: vi.fn(async () => {}),
  writeClipboardAfter: async (text: string, ready: Promise<void>) => { await ready; await writeClipboard(text) },
}))
afterEach(() => { cleanup(); vi.clearAllMocks() })

function props(rawMode = false): ComponentProps<typeof ConversationView> {
  const items = [
    { turnId: 'turn', item: { id: 'user', type: 'userMessage', content: [{ type: 'text' as const, text: '问题', text_elements: [] }] } },
    { turnId: 'turn', item: { id: 'answer', type: 'agentMessage', text: '答案', phase: 'final_answer' as const } },
  ]
  return { threadId: 'origin', cwd: '/repo', provider: 'codex', items,
    turns: [{ id: 'turn', items: items.map(e => e.item), status: 'completed', error: null, startedAt: 1, completedAt: 2, durationMs: 1 }],
    approvals: [], workspace: null, workspaces: [], workspaceChanging: false,
    initialScrollTop: null, scrollToLatestRequest: 0, hasOlderTurns: false, loadingOlderTurns: false,
    onAnswerApproval: vi.fn(), onLoadOlderTurns: vi.fn(), onScrollPosition: vi.fn(),
    onWorkspaceChange: vi.fn(), onChooseWorkspace: vi.fn(), onRawModeToggle: vi.fn(),
    rawMode, working: false, workingTurnId: null, workingStartedAt: null }
}

it.each([false, true])('copies exact user and assistant identities alongside text copy (raw=%s)', async raw => {
  render(<ConversationView {...props(raw)} />)
  const buttons = screen.getAllByRole('button', { name: '复制消息引用' })
  expect(buttons).toHaveLength(2)
  fireEvent.click(buttons[0])
  await waitFor(() => expect(writeClipboard).toHaveBeenLastCalledWith('harness-message://codex/origin/turn/user'))
  fireEvent.click(buttons[1])
  await waitFor(() => expect(writeClipboard).toHaveBeenLastCalledWith('harness-message://codex/origin/turn/answer'))
  fireEvent.click(screen.getAllByRole('button', { name: '复制消息' })[0])
  await waitFor(() => expect(writeClipboard).toHaveBeenLastCalledWith('问题'))
})

it('does not invent identifiers for unpersisted messages or unsupported providers', () => {
  const options = props()
  delete options.items[0].item.id
  const { rerender } = render(<ConversationView {...options} />)
  expect(screen.getAllByRole('button', { name: '复制消息引用' })).toHaveLength(1)
  rerender(<ConversationView {...props()} threadId="claude:session" provider="claude" />)
  expect(screen.queryByRole('button', { name: '复制消息引用' })).toBeNull()
})

it('copies stable Claude user and assistant UUIDs', async () => {
  const options = props()
  const items = options.items.map((entry, index) => ({ ...entry, item: { ...entry.item,
    providerTurnId: 'native-user', providerMessageId: index ? 'native-answer' : 'native-user' } }))
  render(<ConversationView {...options} items={items} turns={options.turns.map(turn => ({ ...turn, items: items.map(entry => entry.item) }))} threadId="claude:origin" provider="claude" />)
  const buttons = screen.getAllByRole('button', { name: '复制消息引用' })
  fireEvent.click(buttons[0])
  await waitFor(() => expect(writeClipboard).toHaveBeenLastCalledWith('harness-message://claude/claude%3Aorigin/native-user/native-user'))
  fireEvent.click(buttons[1])
  await waitFor(() => expect(writeClipboard).toHaveBeenLastCalledWith('harness-message://claude/claude%3Aorigin/native-user/native-answer'))
})

it('saves only explicitly copied SuperBot messages before publishing the reference', async () => {
  const save = vi.spyOn(runtime, 'saveSuperbotReference').mockResolvedValue(undefined)
  const { items, turns } = superbotTranscript({
    session: {} as SuperbotSnapshot['session'], pending: {}, events: [],
    page: { has_more: false, next_cursor: null, messages: [
      { id: 'user', task_id: 'task', role: 'user', content: '问题', created_at: '' },
      { id: 'answer', role: 'assistant', content: '答案', created_at: '' },
    ] },
  })
  render(<ConversationView {...props()} threadId="superbot:one" provider="superbot" referenceTitle="标题" items={items} turns={turns} />)
  const buttons = screen.getAllByRole('button', { name: '复制消息引用' })
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(buttons[0])
  await waitFor(() => expect(writeClipboard).toHaveBeenCalledWith('harness-message://superbot/superbot%3Aone/task/user'))
  expect(save).toHaveBeenCalledWith({ threadId: 'superbot:one', turnId: 'task', itemId: 'user' }, { name: '标题', role: 'user', text: '问题' })
  save.mockRejectedValueOnce(new Error('disk full'))
  fireEvent.click(buttons[1])
  await waitFor(() => expect(buttons[1].className).toBe('failed'))
  expect(writeClipboard).toHaveBeenCalledTimes(1)
  fireEvent.click(buttons[1])
  await waitFor(() => expect(writeClipboard).toHaveBeenCalledWith('harness-message://superbot/superbot%3Aone/answer/answer'))
  expect(save).toHaveBeenLastCalledWith({ threadId: 'superbot:one', turnId: 'answer', itemId: 'answer' }, { name: '标题', role: 'assistant', text: '答案' })
  save.mockRestore()
})

it('folds only the generated study opening and preserves its reference and raw text', () => {
  const options = props()
  const content = options.items[0].item.content!
  content[0] = { type: 'text', text: '你的角色是学习导师。\n开始今天的学习。', text_elements: [] }
  const { container, rerender } = render(<ConversationView {...options} studyLabel="学习导师" />)
  const opening = container.querySelector('details.study-opening')!
  expect(opening.hasAttribute('open')).toBe(false)
  expect(screen.getByText('学习导师')).toBeTruthy()
  fireEvent.click(screen.getByText('查看开场说明'))
  expect(opening.textContent).toContain('开始今天的学习')
  expect(opening.querySelector('[aria-label="复制消息引用"]')).toBeTruthy()
  rerender(<ConversationView {...options} studyLabel="学习导师" rawMode />)
  expect(screen.queryByText('查看开场说明')).toBeNull()
  rerender(<ConversationView {...options} studyLabel="学习导师" hasOlderTurns />)
  expect(screen.queryByText('查看开场说明')).toBeNull()
  rerender(<ConversationView {...options} />)
  expect(screen.queryByText('查看开场说明')).toBeNull()
})
