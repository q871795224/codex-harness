// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AsyncWaitTask } from '../../core/async-waits/types'
import type { SuperbotSession } from '../../core/superbot/types'
import { RelayWorkerCards, SuperbotRelayCard } from './SuperbotRelayCard'
import type { SuperbotRelayWorker } from '../../core/superbot/types'
import { runtime } from '../../core/runtime/bridge'
vi.mock('../../core/runtime/bridge', () => ({ runtime: { relaySuperbotAction: vi.fn(), openSessionLink: vi.fn() } }))
const worker: SuperbotRelayWorker = { taskId: 't1', outcome: 'capabilityBlocked', label: '缺少工具', actionPending: false, canRecheck: false, successorThreadId: null }
beforeEach(() => { vi.resetAllMocks() })
afterEach(cleanup)
it('lets the user continue the same cloud task with new information', async () => {
  const refresh = vi.fn().mockResolvedValue(undefined)
  render(<SuperbotRelayCard threadId="superbot:a" worker={worker} disabled={false} onChanged={refresh} />)
  expect((screen.getByText('补充并继续 SuperBot') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('给 SuperBot 的补充信息'), { target: { value: '已经补好工具，请继续原任务' } })
  fireEvent.click(screen.getByText('补充并继续 SuperBot'))
  await waitFor(() => expect(runtime.relaySuperbotAction).toHaveBeenCalledWith('superbot:a', 't1', 'continue', '已经补好工具，请继续原任务'))
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
})
it('requires an explicit click for Codex takeover and disables duplicate submissions', async () => {
  let finish!: () => void
  vi.mocked(runtime.relaySuperbotAction).mockReturnValue(new Promise(resolve => { finish = () => resolve(worker) }))
  render(<SuperbotRelayCard threadId="superbot:a" worker={worker} disabled={false} onChanged={async () => {}} />)
  expect(runtime.relaySuperbotAction).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('转 Codex 继续处理'))
  fireEvent.click(screen.getByText('转 Codex 继续处理'))
  expect(runtime.relaySuperbotAction).toHaveBeenCalledTimes(1)
  await act(async () => finish())
})
it('only permits verification after an uncertain cloud send, never another send or takeover', async () => {
  render(<SuperbotRelayCard threadId="superbot:a" worker={{ ...worker, actionPending: true, canRecheck: true }} disabled={false} onChanged={async () => {}} />)
  expect(screen.queryByText('转 Codex 继续处理')).toBeNull()
  expect(screen.queryByText('补充并继续 SuperBot')).toBeNull()
  fireEvent.click(screen.getByText('我已核对，重新检查结果'))
  await waitFor(() => expect(runtime.relaySuperbotAction).toHaveBeenCalledWith('superbot:a', 't1', 'recheck', undefined))
})
it('opens an existing takeover instead of creating a second Codex session', async () => {
  vi.mocked(runtime.openSessionLink).mockResolvedValue(undefined)
  render(<SuperbotRelayCard threadId="superbot:a" worker={{ ...worker, successorThreadId: 'codex-child' }} disabled={false} onChanged={async () => {}} />)
  fireEvent.click(screen.getByText('打开接手会话'))
  await waitFor(() => expect(runtime.openSessionLink).toHaveBeenCalledWith('codex-harness://session?thread=codex-child'))
  expect(runtime.relaySuperbotAction).not.toHaveBeenCalled()
})

it.each([
  ['转 Codex 继续处理', 'codex', 'codex-d'],
  ['直接回传当前结果', 'forward', 'claude:parent'],
  ['完善 SuperBot 能力', 'repair', 'claude:parent'],
] as const)('routes %s to the accepted session without editing a draft', async (label, action, target) => {
  vi.mocked(runtime.relaySuperbotAction).mockResolvedValue({ ...worker, successorThreadId: action === 'codex' ? target : null })
  render(<SuperbotRelayCard threadId="superbot:a" parent="claude:parent" worker={worker} disabled={false} onChanged={async () => {}} />)
  fireEvent.click(screen.getByText(label))
  expect(runtime.relaySuperbotAction).toHaveBeenCalledWith('superbot:a', 't1', action, undefined)
  await waitFor(() => expect(runtime.openSessionLink).toHaveBeenCalledWith('codex-harness://session?thread=' + encodeURIComponent(target)))
})

it('shows the blocked reply on demand in its parent, keeping repair separate from takeover', async () => {
  vi.mocked(runtime.relaySuperbotAction).mockResolvedValue({ ...worker, reply: '没有权限读取日志' })
  const props = { threadId: 'superbot:a', parent: 'parent', title: '调查', worker, disabled: false, onChanged: async () => {} }
  const view = render(<SuperbotRelayCard {...props} />)
  expect(runtime.relaySuperbotAction).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('查看 SuperBot 当前回复'))
  expect(await screen.findByText('没有权限读取日志')).toBeTruthy()
  expect(runtime.relaySuperbotAction).toHaveBeenCalledWith('superbot:a', 't1', 'preview', undefined)
  expect(runtime.openSessionLink).not.toHaveBeenCalled()
  view.rerender(<SuperbotRelayCard {...props} worker={{ ...worker, repairRequested: true }} />)
  expect(screen.queryByText('完善 SuperBot 能力')).toBeNull()
  expect(screen.getByText('转 Codex 继续处理')).toBeTruthy()
  expect(screen.getByText(/原任务仍暂停/)).toBeTruthy()
})

it('keeps a handoff visible in the correct parent until the batch is sent', async () => {
  const task = { id: 'wait', title: '子会话「日志」', threadId: 'parent', status: 'paused', revision: 2,
    target: { type: 'session', threadId: 'superbot:a', turnId: 't1' } } as AsyncWaitTask
  const session = { id: 'a', harnessRelayParent: 'parent', harnessRelayWorker: worker } as SuperbotSession
  const props = { parent: 'parent', tasks: [task], sessions: [session], refresh: vi.fn().mockResolvedValue([]) }
  const view = render(<RelayWorkerCards {...props} parent="other" />)
  expect(screen.queryByText('子会话「日志」')).toBeNull()
  view.rerender(<RelayWorkerCards {...props} />)
  expect(screen.getByText('子会话「日志」')).toBeTruthy()
  expect(screen.getByText('转 Codex 继续处理')).toBeTruthy()
  expect(props.refresh).toHaveBeenCalledOnce()
  view.rerender(<RelayWorkerCards {...props} tasks={[{ ...task, status: 'ready' }]}
    sessions={[{ ...session, harnessRelayWorker: { ...worker, successorThreadId: 'codex-d' } }]} />)
  expect(screen.getByText('打开接手会话')).toBeTruthy()
  expect(screen.queryByText('转 Codex 继续处理')).toBeNull()
  view.rerender(<RelayWorkerCards {...props} tasks={[]} />)
  expect(screen.queryByText('打开接手会话')).toBeNull()
})
