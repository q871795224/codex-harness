// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Thread } from '../../core/domain/codex'
import { runtime } from '../../core/runtime/bridge'
import { useRelayChildCost } from './useRelayChildCost'

vi.mock('../../core/runtime/bridge', () => ({ runtime: {
  relayChildIds: vi.fn(), readThreadCreditUsage: vi.fn(), readThreadCost: vi.fn(),
  readClaudeSessionStatus: vi.fn(), recordClientDiagnostic: vi.fn(async () => undefined),
} }))
const parent = { id: 'claude:parent', harnessRelay: true, cwd: '/relay' } as Thread
const known = { usdMicros: 7_486_389, estimated: false, stale: false, observedAt: 1000 }
const working = { [parent.id]: true }
const settle = () => act(async () => { await Promise.resolve() })
const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(runtime.relayChildIds).mockResolvedValue(['child'])
  vi.mocked(runtime.readClaudeSessionStatus).mockResolvedValue({ costUsd: 16.87 } as never)
  vi.mocked(runtime.readThreadCreditUsage).mockResolvedValue({ creditsMicros: 0, nativeUsdMicros: null, usdMicros: 0 })
  vi.mocked(runtime.readThreadCost).mockResolvedValue(known)
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks() })

it('retains per-child costs and exposes missing/regressing readings instead of a complete zero total', async () => {
  const { result } = renderHook(() => useRelayChildCost(parent, [], working, true, null))
  await settle()
  expect(result.current?.childCost).toMatchObject({ count: 1, priced: 1, usd: 7.486389, stale: 0 })
  vi.mocked(runtime.readThreadCost).mockResolvedValue({ ...known, stale: true })
  await advance()
  expect(result.current?.childCost).toMatchObject({ count: 1, priced: 1, usd: 7.486389, stale: 1 })
})

it('counts unknown children as unpriced, including archived children outside the loaded catalog', async () => {
  vi.mocked(runtime.relayChildIds).mockResolvedValue(['child', 'archived'])
  vi.mocked(runtime.readThreadCost).mockResolvedValueOnce(known).mockResolvedValueOnce(null)
  const { result } = renderHook(() => useRelayChildCost(parent, [], {}, true, null))
  await settle()
  expect(result.current?.childCost).toMatchObject({ count: 2, priced: 1, usd: 7.486389 })
})

it('does not query cloud worker costs through the local Codex protocol', async () => {
  vi.mocked(runtime.relayChildIds).mockResolvedValue(['superbot:cloud', 'child'])
  const { result } = renderHook(() => useRelayChildCost(parent, [], {}, true, null))
  await settle()
  expect(runtime.readThreadCost).toHaveBeenCalledWith('child')
  expect(runtime.readThreadCost).not.toHaveBeenCalledWith('superbot:cloud')
  expect(result.current?.childCost).toMatchObject({ count: 2, priced: 1 })
})

it('keeps a known group visible as unavailable when loading the child registry fails', async () => {
  const { result } = renderHook(() => useRelayChildCost(parent, [], working, true, null))
  await settle()
  vi.mocked(runtime.relayChildIds).mockRejectedValue(new Error('offline'))
  await advance()
  expect(result.current?.childCost).toMatchObject({ count: 1, usd: 7.486389, unavailable: true })
})

it('does not apply a late group response after selecting a different parent', async () => {
  let resolve!: (ids: string[]) => void
  vi.mocked(runtime.relayChildIds).mockImplementationOnce(() => new Promise(done => { resolve = done }))
  const { result, rerender } = renderHook(({ thread }) => useRelayChildCost(thread, [], {}, true, null), { initialProps: { thread: parent } })
  rerender({ thread: { ...parent, id: 'claude:other' } })
  await settle()
  expect(result.current?.threadId).toBe('claude:other')
  await act(async () => { resolve(['old-child']) })
  expect(result.current?.threadId).toBe('claude:other')
})
