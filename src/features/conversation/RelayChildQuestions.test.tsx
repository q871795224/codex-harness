// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { ApprovalRequest, Thread } from '../../core/domain/codex'
import { RelayChildQuestions } from './RelayChildQuestions'

vi.mock('../../core/runtime/bridge', () => ({ runtime: { getAppState: async () => null, setAppState: async () => undefined } }))
it('answers the original child request from a Claude parent and removes the mirror when resolved', async () => {
  const parent = { id: 'claude:p', harnessRelay: true } as Thread
  const child = { id: 'c', name: '后端测试', harnessRelayParent: parent.id } as Thread
  const request: ApprovalRequest = { threadId: child.id, id: 17, method: 'item/tool/requestUserInput',
    params: { turnId: 'turn', questions: [{ id: 'q', header: '环境', question: '选环境', options: [{ label: 'TEST', description: '测试' }] }] } }
  const props = { parent, threads: [child, parent], approvals: { c: [request], unrelated: [request] }, details: {}, activeTurnIds: {}, steers: {},
    sendShortcut: 'mod-enter' as const, onAnswer: vi.fn().mockResolvedValue(undefined) }
  const view = render(<RelayChildQuestions {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: /TEST/ }))
  fireEvent.click(screen.getByRole('button', { name: '提交回答' }))
  await waitFor(() => expect(props.onAnswer).toHaveBeenCalledWith(request, { answers: { q: { answers: ['TEST'] } } }))
  view.rerender(<RelayChildQuestions {...props} approvals={{}} />)
  expect(screen.queryByText('后端测试 需要你回答')).toBeNull()
})
