// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ThreadCreditUsage } from '../../core/domain/codex'
import { runtime } from '../../core/runtime/bridge'
import { useThreadCreditUsage } from './useThreadCreditUsage'

vi.mock('../../core/runtime/bridge', () => ({ runtime: {
  readThreadCreditUsage: vi.fn(), recordClientDiagnostic: vi.fn(async () => undefined),
} }))

const zero: ThreadCreditUsage = { creditsMicros: 0, nativeUsdMicros: 0, usdMicros: null }
const dollars: ThreadCreditUsage = { creditsMicros: null, nativeUsdMicros: 1_030_000, usdMicros: null }
const selected = { enabled: true, threadId: 'thread-a', working: true, turnId: 'turn-a', completedAt: null as number | null }
const read = vi.mocked(runtime.readThreadCreditUsage)
beforeEach(() => { vi.useFakeTimers(); read.mockResolvedValue(zero) })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks() })
const settle = () => act(async () => { await Promise.resolve() })
const advance = (ms = 15_000) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

it('refreshes zero to a real amount during the same running turn without refetching on renders', async () => {
  read.mockResolvedValueOnce(zero).mockResolvedValue(dollars)
  const { result, rerender, unmount } = renderHook(useThreadCreditUsage, { initialProps: selected })
  await settle()
  expect(result.current.usage).toEqual(zero)
  rerender({ ...selected })
  expect(read).toHaveBeenCalledTimes(1)
  await advance()
  expect(read).toHaveBeenLastCalledWith('thread-a', expect.objectContaining({ trigger: 'running_poll' }))
  expect(result.current.usage).toEqual(dollars)
  expect(result.current.status).toBe('ready')
  unmount()
  await advance(60_000)
  expect(read).toHaveBeenCalledTimes(2)
})

it('rechecks after completion even when the ledger initially returns a successful zero', async () => {
  const { result, rerender } = renderHook(useThreadCreditUsage, { initialProps: selected })
  await settle()
  await act(async () => { rerender({ ...selected, working: false, completedAt: 1000 }) })
  expect(read).toHaveBeenCalledTimes(2)
  read.mockResolvedValue(dollars)
  await advance()
  expect(result.current.usage).toEqual(dollars)
  await advance(15_000 * 10)
  expect(read).toHaveBeenCalledTimes(4) // initial running read + three completion reads
})

it('serializes reads across a turn transition and discards the superseded response', async () => {
  let resolve!: (value: ThreadCreditUsage) => void
  read.mockImplementationOnce(() => new Promise(done => { resolve = done })).mockResolvedValue(dollars)
  const { result, rerender } = renderHook(useThreadCreditUsage, { initialProps: selected })
  await act(async () => { rerender({ ...selected, working: false, completedAt: 1000 }) })
  await advance()
  expect(read).toHaveBeenCalledTimes(1)
  await act(async () => { resolve(zero) })
  expect(read).toHaveBeenCalledTimes(2)
  expect(result.current.usage).toEqual(dollars)
  expect(runtime.recordClientDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
    event: 'refresh.discarded', threadId: 'thread-a', attemptId: expect.any(String),
  }))
})

it('keeps different threads independent and never applies a late response to the new selection', async () => {
  let resolve!: (value: ThreadCreditUsage) => void
  read.mockImplementationOnce(() => new Promise(done => { resolve = done })).mockResolvedValue(dollars)
  const { result, rerender } = renderHook(useThreadCreditUsage, { initialProps: selected })
  await act(async () => { rerender({ ...selected, threadId: 'thread-b' }) })
  expect(result.current.usage).toEqual(dollars)
  expect(read).toHaveBeenLastCalledWith('thread-b', expect.any(Object))
  await act(async () => { resolve(zero) })
  expect(result.current.usage).toEqual(dollars)
  await advance()
  expect(read.mock.calls.map(call => call[0])).toEqual(['thread-a', 'thread-b', 'thread-b'])
})

it('marks failed reads stale, retries them, and clears an old amount when the server reports unavailable', async () => {
  read.mockResolvedValueOnce(dollars).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(null)
  const { result } = renderHook(useThreadCreditUsage, { initialProps: selected })
  await settle()
  const lastSuccess = result.current.updatedAt
  await advance()
  expect(result.current).toMatchObject({ usage: dollars, status: 'error', updatedAt: lastSuccess })
  await advance()
  expect(result.current).toMatchObject({ usage: null, status: 'unavailable' })
})

it('does not convert credit-only usage into dollars or keep retrying an idle session forever', async () => {
  read.mockResolvedValue({ creditsMicros: 10_000_000, nativeUsdMicros: null, usdMicros: null })
  const { result } = renderHook(useThreadCreditUsage, { initialProps: { ...selected, working: false } })
  await settle()
  expect(result.current.status).toBe('unavailable')
  await advance(15_000 * 10)
  expect(read).toHaveBeenCalledTimes(3)
})

it('does not query a disabled provider and stops polling when disabled', async () => {
  const { result, rerender } = renderHook(useThreadCreditUsage, { initialProps: { ...selected, enabled: false } })
  await advance()
  expect(read).not.toHaveBeenCalled()
  await act(async () => { rerender(selected) })
  expect(result.current.usage).toEqual(zero)
  await act(async () => { rerender({ ...selected, enabled: false }) })
  expect(result.current).toMatchObject({ usage: null, status: undefined })
  await advance()
  expect(read).toHaveBeenCalledTimes(1)
})
