// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useViewHistory, VIEW_HISTORY_KEY, viewConversation } from './useViewHistory'

afterEach(cleanup)

it('restores a separate conversation for each view after remounting', async () => {
  const values = new Map<string, string>()
  const storage = {
    getAppState: vi.fn(async (key: string) => values.get(key) ?? null),
    setAppState: vi.fn(async (key: string, value: string) => { values.set(key, value) }),
  }
  const first = renderHook(() => useViewHistory(storage, vi.fn()))
  await act(async () => {})
  act(() => {
    first.result.current.remember('conversation', 'work')
    first.result.current.remember('team', 'lesson')
    first.result.current.remember('conversation', 'claude:other-work')
  })
  await waitFor(() => expect(JSON.parse(values.get(VIEW_HISTORY_KEY)!)).toEqual({
    conversation: 'claude:other-work', team: 'lesson',
  }))
  first.unmount()
  const second = renderHook(() => useViewHistory(storage, vi.fn()))
  await waitFor(() => expect(second.result.current.history).toEqual({
    conversation: 'claude:other-work', team: 'lesson',
  }))
})

it('merges a late restore without overwriting a conversation chosen while loading', async () => {
  let finish!: (raw: string) => void
  const storage = {
    getAppState: () => new Promise<string>((resolve) => { finish = resolve }),
    setAppState: vi.fn(async (_key: string, _value: string) => {}),
  }
  const { result } = renderHook(() => useViewHistory(storage, vi.fn()))
  act(() => result.current.remember('team', 'new-lesson'))
  expect(storage.setAppState).not.toHaveBeenCalled()
  await act(async () => finish(JSON.stringify({ conversation: 'work', team: 'old-lesson' })))
  expect(result.current.history).toEqual({ conversation: 'work', team: 'new-lesson' })
  expect(JSON.parse(storage.setAppState.mock.calls[0][1])).toEqual(result.current.history)
})

it('keeps navigation memory usable when preference persistence fails', async () => {
  const report = vi.fn()
  const storage = { getAppState: async () => null, setAppState: vi.fn(async () => { throw new Error('disk full') }) }
  const { result } = renderHook(() => useViewHistory(storage, report))
  await act(async () => {})
  act(() => result.current.remember('team', 'lesson'))
  await waitFor(() => expect(report).toHaveBeenCalledOnce())
  expect(result.current.history.team).toBe('lesson')
})

it('restores the remembered conversation regardless of manual ordering and handles unavailable targets', () => {
  const threads = [
    { id: 'pinned', updatedAt: 1 },
    { id: 'recent', updatedAt: 20, recencyAt: 40 },
    { id: 'last-opened', updatedAt: 30 },
  ]
  expect(viewConversation(threads, 'last-opened')?.id).toBe('last-opened')
  expect(viewConversation(threads, 'deleted-or-archived')?.id).toBe('recent')
  expect(viewConversation(threads)?.id).toBe('recent')
  expect(viewConversation([], 'deleted')).toBeUndefined()
})
