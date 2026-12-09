// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SuperbotRelayCard } from './SuperbotRelayCard'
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
  fireEvent.click(screen.getByText('转 Codex 接手'))
  fireEvent.click(screen.getByText('转 Codex 接手'))
  expect(runtime.relaySuperbotAction).toHaveBeenCalledTimes(1)
  await act(async () => finish())
})
it('only permits verification after an uncertain cloud send, never another send or takeover', async () => {
  render(<SuperbotRelayCard threadId="superbot:a" worker={{ ...worker, actionPending: true, canRecheck: true }} disabled={false} onChanged={async () => {}} />)
  expect(screen.queryByText('转 Codex 接手')).toBeNull()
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
