// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { ConversationView } from './ConversationView'

afterEach(cleanup)

it.each([false, true])('shows Claude background work without reopening the completed answer (raw=%s)', rawMode => {
  const answer = { type: 'agentMessage', id: 'answer', text: '前台已完成', phase: 'final_answer' as const }
  const props: ComponentProps<typeof ConversationView> = {
    threadId: 'claude:fixture', provider: 'claude', cwd: '/fixture',
    items: [{ turnId: 'first', item: answer }],
    turns: [{ id: 'first', status: 'completed', items: [answer], error: null,
      startedAt: 1, completedAt: 2, durationMs: 1 }],
    approvals: [], workspace: null, workspaces: [], workspaceChanging: false,
    initialScrollTop: null, scrollToLatestRequest: 0, hasOlderTurns: false, loadingOlderTurns: false,
    onAnswerApproval: vi.fn(), onLoadOlderTurns: vi.fn(), onScrollPosition: vi.fn(),
    onWorkspaceChange: vi.fn(), onChooseWorkspace: vi.fn(), onRawModeToggle: vi.fn(),
    rawMode, working: true, backgroundWorking: true, workingTurnId: null, workingStartedAt: null,
  }
  const { container, rerender } = render(<ConversationView {...props} />)
  expect(screen.getByText('前台已完成')).toBeTruthy()
  expect(screen.getByText('后台执行中')).toBeTruthy()
  expect(container.querySelector('.conversation-turn.running')).toBeNull()
  rerender(<ConversationView {...props} working={false} backgroundWorking={false} />)
  expect(screen.queryByText('后台执行中')).toBeNull()
})

it.each(['harness_session_spawn', 'mcp__harness__harness_session_send'])('hides duplicate dispatch receipts from %s and keeps immediate answers and warnings', tool => {
  const open = vi.fn()
  const receipt = { status: 'running', threadId: 'child', turnId: 'child-turn', title: '测试回归', callbackWarning: null }
  const props = (answer: string, warning?: string): ComponentProps<typeof ConversationView> => ({
    threadId: 'parent', relay: true, provider: 'codex', cwd: '/fixture', turns: [],
    items: [
      { turnId: 't', item: { id: 'call', type: 'dynamicToolCall', tool, success: true,
        contentItems: [{ type: 'inputText', text: JSON.stringify({ ...receipt, callbackWarning: warning }) }] } },
      { turnId: 't', item: { id: 'answer', type: 'agentMessage', text: answer, phase: 'final_answer' } },
    ], approvals: [], workspace: null, workspaces: [], workspaceChanging: false,
    initialScrollTop: null, scrollToLatestRequest: 0, hasOlderTurns: false, loadingOlderTurns: false,
    onAnswerApproval: vi.fn(), onLoadOlderTurns: vi.fn(), onScrollPosition: vi.fn(), onOpenThread: open,
    onWorkspaceChange: vi.fn(), onChooseWorkspace: vi.fn(), onRawModeToggle: vi.fn(),
    rawMode: false, working: false, workingTurnId: null, workingStartedAt: null,
  })
  const view = render(<ConversationView {...props('已派发。')} />)
  expect(screen.queryByText(/已派发/)).toBeNull()
  expect(screen.queryByRole('button', { name: /测试回归/ })).toBeNull()
  expect(screen.queryByText('最终回答')).toBeNull()
  expect(screen.queryByText('执行过程')).toBeNull()
  view.rerender(<ConversationView {...props('工单链接 https://example.com/ticket/1')} />)
  expect(screen.getByRole('link', { name: /example.com/ })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /测试回归/ })).toBeNull()
  view.rerender(<ConversationView {...props('已派发。', '自动回调登记失败')} />)
  expect(screen.getByRole('alert').textContent).toContain('回调登记失败')
  expect(screen.getByText('最终回答')).toBeTruthy()
})
