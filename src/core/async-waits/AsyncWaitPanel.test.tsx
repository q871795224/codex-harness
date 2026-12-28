// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AsyncWaitPanel } from './AsyncWaitPanel'
import { AsyncWaitApprovals } from './AsyncWaitApprovals'
import { runtime } from '../runtime/bridge'
import type { AsyncWaitTask } from './types'
vi.mock('../runtime/bridge', () => ({ runtime: { listAsyncWaits: vi.fn(), listenAsyncWaits: vi.fn(async () => () => {}), asyncWaitAction: vi.fn(), reviewAsyncWait: vi.fn() } }))
beforeEach(() => vi.clearAllMocks())
afterEach(cleanup)
it('lets users find waits in other conversations and resume paused checks without sending chat input', async () => {
  const task = { id: 'cert', threadId: 'origin', status: 'paused', title: 'Certificate', summary: 'login expired', continuation: 'Verify HTTPS', deadline: 1000, lastCheckedAt: null } as AsyncWaitTask
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [task], schedulerError: null })
  const open = vi.fn()
  render(<AsyncWaitPanel threadId="other" onOpenThread={open} />)
  await waitFor(() => expect(screen.getByText('当前会话没有异步等待。')).toBeTruthy())
  fireEvent.click(screen.getByLabelText('查看所有会话'))
  expect(screen.getByText('login expired')).toBeTruthy()
  fireEvent.click(screen.getByText('打开来源会话')); expect(open).toHaveBeenCalledWith('origin')
  await act(async () => fireEvent.click(screen.getByText('重新检查并继续')))
  expect(runtime.asyncWaitAction).toHaveBeenCalledWith('cert', 'resume')
})

it('opens the dedicated page across conversations and filters completed tasks', async () => {
  const make = (id: string, status: AsyncWaitTask['status']) => ({ id, threadId: 'origin', status, title: id, summary: status, continuation: 'Review', deadline: 1000, lastCheckedAt: null }) as AsyncWaitTask
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [make('Waiting certificate', 'waiting'), make('Finished bot', 'delivered')], schedulerError: null })
  const open = vi.fn()
  render(<AsyncWaitPanel threadId="another" view="page" onOpenThread={open} />)
  await waitFor(() => expect(screen.getByText('Waiting certificate')).toBeTruthy())
  expect(screen.getByRole('heading', { name: '异步任务' })).toBeTruthy()
  expect((screen.getByLabelText('查看所有会话') as HTMLInputElement).checked).toBe(true)
  expect(screen.queryByText('Finished bot')).toBeNull()
  fireEvent.change(screen.getByLabelText('状态'), { target: { value: 'pending' } })
  expect(screen.queryByText('Finished bot')).toBeNull()
  fireEvent.click(screen.getByText('打开来源会话'))
  expect(open).toHaveBeenCalledWith('origin')
  fireEvent.change(screen.getByLabelText('状态'), { target: { value: 'ended' } })
  expect(screen.queryByText('Waiting certificate')).toBeNull()
  expect(screen.getByText('Finished bot')).toBeTruthy()
})
it('keeps the dedicated page visible when no asynchronous tasks exist', async () => {
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [], schedulerError: null })
  render(<AsyncWaitPanel threadId="origin" view="page" />)
  await waitFor(() => expect(runtime.listAsyncWaits).toHaveBeenCalled())
  expect(screen.getByRole('region', { name: '异步任务' })).toBeTruthy()
  expect(screen.getByText('没有符合条件的异步任务。任务由 Agent 创建后会显示在这里。')).toBeTruthy()
})

it('keeps continuation and observations collapsed while showing checks alongside the task title', async () => {
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [{ id: 'reply', threadId: 'origin', status: 'waiting', title: '等待回复', summary: '尚无回复', lastObservation: 'previous observation', continuation: 'Internal continuation instructions', lastCheckedAt: 1700000000, deadline: 1700000300 } as AsyncWaitTask], schedulerError: null })
  render(<AsyncWaitPanel threadId="origin" view="page" />)
  await screen.findByText('等待回复')
  const details = screen.getByText('详情').closest('details')!
  expect(details.open).toBe(false)
  expect(details.textContent).toContain('Internal continuation instructions')
  const heading = screen.getByText('等待回复').parentElement!
  expect(heading.querySelectorAll('time')).toHaveLength(2)
  expect(screen.getByRole('status').className).toContain('waiting')
})

it('requires an explicit user decision for a custom proposal and passes its revision', async () => {
  const task = { id: 'custom', threadId: 'origin', status: 'awaitingApproval', title: '远端实验', displayLabel: '实验结果文件生成', summary: 'pending', condition: '结果文件生成', continuation: '分析结果', cwd: '/test', checkerSource: 'print("readonly")', revision: 7, deadline: 1000 } as AsyncWaitTask
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [task], schedulerError: null })
  render(<AsyncWaitPanel threadId="origin" view="page" />)
  await screen.findByText('同意创建')
  expect(runtime.reviewAsyncWait).not.toHaveBeenCalled()
  expect(screen.getByText('远端实验').closest('[hidden]')).toBeTruthy()
  expect(screen.getByText('实验结果文件生成').closest('[hidden]')).toBeNull()
  for (const value of ['Harness', '5 min', '仅 1 次']) {
    expect(screen.getByText(value).closest('[hidden]')).toBeNull()
  }
  expect(screen.getByText('结果文件生成').closest('[hidden]')).toBeTruthy()
  expect(screen.getByText('分析结果').closest('[hidden]')).toBeTruthy()
  expect(screen.queryByText('尚未检查')).toBeNull()
  const toggle = screen.getByRole('button', { name: '详情' })
  const script = screen.getByText('print("readonly")')
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(script.closest('[hidden]')).toBeTruthy()
  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(script.closest('[hidden]')).toBeNull()
  expect(screen.getByText('分析结果').closest('[hidden]')).toBeNull()
  expect(screen.getByText('/test')).toBeTruthy()
  expect(runtime.reviewAsyncWait).not.toHaveBeenCalled()
  await act(async () => fireEvent.click(screen.getByText('同意创建')))
  expect(runtime.reviewAsyncWait).toHaveBeenCalledWith('custom', 7, true)
})

it('shows the approval in the source conversation and keeps rejection explicit', async () => {
  const task = dockTask({ id: 'custom', status: 'awaitingApproval', revision: 3, condition: '' })
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [task], schedulerError: null })
  const { rerender } = render(<AsyncWaitApprovals threadId="origin" />)
  await screen.findByText('见检查脚本')
  expect(screen.getByRole('heading').textContent).toContain(task.title)
  expect(runtime.reviewAsyncWait).not.toHaveBeenCalled()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '拒绝' })))
  expect(runtime.reviewAsyncWait).toHaveBeenCalledExactlyOnceWith('custom', 3, false)
  rerender(<AsyncWaitApprovals threadId="other" />)
  expect(screen.queryByRole('region', { name: '确认自定义异步任务' })).toBeNull()
})

const dockTask = (patch: Partial<AsyncWaitTask> = {}): AsyncWaitTask => ({
  id: 'reply', threadId: 'origin', status: 'waiting', title: '等待审批回复',
  summary: '暂未收到新回复', condition: '审批人回复后继续', continuation: '读取任务后继续处理',
  cwd: '/test', revision: 1, createdAt: 1700000000, updatedAt: 1700000000,
  deadline: 1700600000, nextCheckAt: 1700000300, lastCheckedAt: 1700000000,
  failures: 0, lastObservation: null, deliveryFailures: 0, nextDeliveryAt: 0,
  turnId: null, deliveryId: null, ...patch,
})

it('shows only unfinished tasks from the current conversation in collapsed rows', async () => {
  const tasks = [
    dockTask(), dockTask({ id: 'other', threadId: 'other', title: '其他会话任务' }),
    ...(['delivered', 'notified', 'cancelled', 'closed'] as const).map(status => dockTask({ id: status, status, title: `结束任务 ${status}` })),
  ]
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: tasks, schedulerError: null })
  const openTasks = vi.fn()
  render(<AsyncWaitPanel threadId="origin" view="dock" onOpenTasks={openTasks} />)
  const toggle = await screen.findByRole('button', { name: '展开异步任务：等待审批回复' })
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(screen.getByText('暂未收到新回复')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toBe('等待外部结果')
  expect(screen.queryByText('其他会话任务')).toBeNull()
  expect(screen.queryAllByText(/结束任务/)).toHaveLength(0)
  expect(screen.queryByText('等待条件：审批人回复后继续')).toBeNull()
  fireEvent.click(toggle)
  expect(screen.queryByText('等待条件：审批人回复后继续')).toBeNull()
  expect(screen.getAllByText('暂未收到新回复')).toHaveLength(1)
  expect(screen.getByText(/^最近检查：/)).toBeTruthy()
  expect(screen.getByText(/^下次检查：/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '查看异步任务' }))
  expect(openTasks).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: '收起异步任务：等待审批回复' }))
  expect(screen.queryByText('等待条件：审批人回复后继续')).toBeNull()
  expect(runtime.asyncWaitAction).not.toHaveBeenCalled()
})

it('updates conversation rows on native events and removes tasks after continuation starts', async () => {
  let changed = () => {}
  const stop = vi.fn()
  vi.mocked(runtime.listenAsyncWaits).mockImplementation(async listener => { changed = listener; return stop })
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [dockTask()], schedulerError: null })
  const { unmount } = render(<AsyncWaitPanel threadId="origin" view="dock" />)
  await screen.findByText('等待审批回复')
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [dockTask({ status: 'ready', summary: '已收到回复' })], schedulerError: null })
  await act(async () => changed())
  expect(screen.getByRole('status').textContent).toBe('已就绪，等待会话空闲')
  expect(screen.getByText('已收到回复')).toBeTruthy()
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [dockTask({ status: 'delivered' })], schedulerError: null })
  await act(async () => changed())
  expect(screen.queryByRole('region', { name: '当前会话的异步任务' })).toBeNull()
  unmount()
  expect(stop).toHaveBeenCalledOnce()
})

it('switches the task scope immediately when changing conversations', async () => {
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [dockTask(), dockTask({ id: 'paused', threadId: 'other', status: 'paused', title: '等待构建' })], schedulerError: null })
  const { rerender } = render(<AsyncWaitPanel threadId="origin" view="dock" />)
  const toggle = await screen.findByRole('button', { name: '展开异步任务：等待审批回复' })
  fireEvent.click(toggle)
  rerender(<AsyncWaitPanel threadId="other" view="dock" />)
  expect(screen.queryByText('等待审批回复')).toBeNull()
  expect(screen.getByRole('status').textContent).toBe('已暂停')
  rerender(<AsyncWaitPanel threadId="origin" view="dock" />)
  expect(screen.getByRole('button', { name: '展开异步任务：等待审批回复' }).getAttribute('aria-expanded')).toBe('false')
})

it('shows sleep wake time and keeps paused, expired and uncertain tasks visible', async () => {
  const statuses = ['awaitingApproval', 'paused', 'expired', 'dispatching', 'uncertain'] as const
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [
    dockTask({ target: { type: 'sleep', wakeAt: 1700000900 } }),
    ...statuses.map(status => dockTask({ id: status, status, title: status })),
  ], schedulerError: null })
  render(<AsyncWaitPanel threadId="origin" view="dock" />)
  fireEvent.click(await screen.findByRole('button', { name: '展开异步任务：等待审批回复' }))
  expect(screen.getByText(/^唤醒时间：/)).toBeTruthy()
  expect(screen.queryByText(/^下次检查：/)).toBeNull()
  expect(screen.getAllByRole('status').map(element => element.textContent)).toEqual([
    '等待外部结果', '等待用户确认', '已暂停', '等待已到期', '提交中／待核对', '提交结果待核对',
  ])
  expect(runtime.reviewAsyncWait).not.toHaveBeenCalled()
})

it('formats sleep summaries in local time and avoids repeating the summary in expanded details', async () => {
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [dockTask({
    target: { type: 'sleep', wakeAt: 1794827437 }, summary: '定时唤醒：1794827437',
    lastObservation: '定时唤醒：1794827437',
  })], schedulerError: null })
  render(<AsyncWaitPanel threadId="origin" view="dock" />)
  fireEvent.click(await screen.findByRole('button', { name: '展开异步任务：等待审批回复' }))
  const localTime = new Date('2026-11-16T11:10:37Z').toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  expect(screen.getByText(`定时唤醒：${localTime}`)).toBeTruthy()
  expect(screen.getByText(`唤醒时间：${localTime}`)).toBeTruthy()
  expect(screen.queryByText(/1794827437/)).toBeNull()
  const details = screen.getByRole('button', { name: '停止' }).closest('.async-wait-dock-details')!
  expect(details.textContent).not.toContain('定时唤醒')
  expect(details.textContent).not.toContain('最近观察')
})

it('keeps sleep errors visible instead of replacing them with the scheduled time', async () => {
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [dockTask({
    target: { type: 'sleep', wakeAt: 1794827437 }, status: 'paused', summary: '来源会话不可用',
  })], schedulerError: null })
  render(<AsyncWaitPanel threadId="origin" view="dock" />)
  expect(await screen.findByText('来源会话不可用')).toBeTruthy()
})

it('stops a wait through the native cancel action, disables duplicate submissions and removes the card', async () => {
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [dockTask()], schedulerError: null })
  let finish!: () => void
  vi.mocked(runtime.asyncWaitAction).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(dockTask({ status: 'cancelled' })) }))
  render(<AsyncWaitPanel threadId="origin" view="dock" />)
  fireEvent.click(await screen.findByRole('button', { name: '展开异步任务：等待审批回复' }))
  fireEvent.click(screen.getByRole('button', { name: '停止' }))
  expect(runtime.asyncWaitAction).toHaveBeenCalledExactlyOnceWith('reply', 'cancel')
  expect((screen.getByRole('button', { name: '停止中…' }) as HTMLButtonElement).disabled).toBe(true)
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [dockTask({ status: 'cancelled' })], schedulerError: null })
  await act(async () => finish())
  expect(screen.queryByRole('region', { name: '当前会话的异步任务' })).toBeNull()
})

it('shows stop failures and lets the user retry', async () => {
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [dockTask()], schedulerError: null })
  vi.mocked(runtime.asyncWaitAction).mockRejectedValueOnce(new Error('cancel unavailable'))
  render(<AsyncWaitPanel threadId="origin" view="dock" />)
  fireEvent.click(await screen.findByRole('button', { name: '展开异步任务：等待审批回复' }))
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '停止' })))
  expect(screen.getByRole('alert').textContent).toContain('cancel unavailable')
  expect((screen.getByRole('button', { name: '停止' }) as HTMLButtonElement).disabled).toBe(false)
})

it.each(['dispatching', 'uncertain'] as const)('requires reviewing a %s task instead of offering stop', async status => {
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [dockTask({ status })], schedulerError: null })
  const openTasks = vi.fn()
  render(<AsyncWaitPanel threadId="origin" view="dock" onOpenTasks={openTasks} />)
  fireEvent.click(await screen.findByRole('button', { name: '展开异步任务：等待审批回复' }))
  expect(screen.queryByRole('button', { name: '停止' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '查看异步任务' }))
  expect(openTasks).toHaveBeenCalledOnce()
})

it('hides an empty conversation dock and surfaces errors without claiming checks are healthy', async () => {
  let changed = () => {}
  vi.mocked(runtime.listenAsyncWaits).mockImplementation(async listener => { changed = listener; return () => {} })
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [dockTask({ threadId: 'other' })], schedulerError: 'scheduler unavailable' })
  render(<AsyncWaitPanel threadId="origin" view="dock" />)
  await waitFor(() => expect(runtime.listAsyncWaits).toHaveBeenCalled())
  expect(screen.queryByRole('region')).toBeNull()
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [dockTask()], schedulerError: 'scheduler unavailable' })
  await act(async () => changed())
  expect(screen.getByRole('alert').textContent).toContain('scheduler unavailable')
  vi.mocked(runtime.listAsyncWaits).mockRejectedValue(new Error('offline'))
  await act(async () => changed())
  expect(screen.getByRole('alert').textContent).toContain('offline')
  expect(screen.getByText('等待审批回复')).toBeTruthy()
})

it('reuses the saved label in the dock and page while keeping the original task accessible', async () => {
  const task = dockTask({ displayLabel: '账单文件生成' })
  vi.mocked(runtime.listAsyncWaits).mockResolvedValue({ data: [task], schedulerError: null })
  const { rerender } = render(<AsyncWaitPanel threadId="origin" view="dock" />)
  await screen.findByRole('button', { name: '展开异步任务：账单文件生成' })
  rerender(<AsyncWaitPanel threadId="origin" view="page" />)
  expect(screen.getByText('账单文件生成').title).toBe(task.title)
  expect(screen.getByText('详情').parentElement?.textContent).toContain(task.condition)
})
