// @vitest-environment jsdom
import { useState } from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PluginHost } from '../../core/plugins/runtime'
import type { SystemNotificationClick } from '../../core/notifications/types'
import { notificationsPlugin, notificationsDefaultInstance } from '../../plugins/notifications'
import { useConversationNavigation, useRevealConversation } from './useConversationNavigation'
import { useInterfaceMode } from './useInterfaceMode'

afterEach(cleanup)

it('routes macOS clicks from regular to learning, between lessons, and back after the index loads', async () => {
  const storage = { getAppState: async () => null, setAppState: vi.fn(async () => {}) }
  const owned = new Set(['lesson', 'review'])
  const { result, rerender } = renderHook(
    ({ loaded }) => {
      const [selected, select] = useState('regular')
      const [chat, setChat] = useState('')
      const { mode, selectMode } = useInterfaceMode(storage, vi.fn())
      const navigation = useConversationNavigation(async (id) => select(id))
      useRevealConversation(navigation.target, selected, loaded ? owned : undefined, (next, id) => {
        setChat(id)
        selectMode(next)
      })
      return { mode, chat, selected, openThread: navigation.openThread }
    },
    { initialProps: { loaded: false } },
  )
  let click!: (event: SystemNotificationClick) => void
  const subscribe = () => () => {}
  const host = new PluginHost([notificationsPlugin], {
    storage: () => ({
      async get<T>() {
        return null as T | null
      },
      async set() {},
    }),
    services: {
      'harness.conversations': {
        openThread: result.current.openThread,
        onMessageSubmitted: subscribe,
        onTurnCompleted: subscribe,
      },
      'harness.systemNotifications': {
        requestPermission: async () => true,
        dismissThread: async () => {},
        onClick: async (listener: typeof click) => {
          click = listener
          return () => {}
        },
      },
    },
  })
  await host.syncInstances([notificationsDefaultInstance])
  await act(async () => click({ threadId: 'lesson' }))
  expect(storage.setAppState).not.toHaveBeenCalled()
  rerender({ loaded: true })
  expect(result.current).toMatchObject({ mode: 'team', selected: 'lesson', chat: 'lesson' })
  await act(async () => click({ threadId: 'review' }))
  expect(result.current).toMatchObject({ mode: 'team', selected: 'review', chat: 'review' })
  await act(async () => click({ threadId: 'regular' }))
  expect(result.current).toMatchObject({ mode: 'conversation', selected: 'regular', chat: '' })
  await act(async () => click({ threadId: 'regular' }))
  await waitFor(() => expect(storage.setAppState).toHaveBeenCalledTimes(4))
  await host.syncInstances([])
})

it('ignores an older open finishing late and does not reopen after a manual selection', async () => {
  let finish!: () => void
  const slow = new Promise<void>((resolve) => {
    finish = resolve
  })
  const reveal = vi.fn()
  const { result, rerender } = renderHook(
    ({ selected }) => {
      const nav = useConversationNavigation(async (id) => {
        if (id === 'slow') await slow
      })
      useRevealConversation(nav.target, selected, new Set(['slow']), reveal)
      return nav
    },
    { initialProps: { selected: 'regular' } },
  )
  const earlier = result.current.openThread('slow')
  await act(async () => result.current.openThread('regular'))
  await act(async () => {
    finish()
    await earlier
  })
  rerender({ selected: 'slow' })
  expect(reveal).toHaveBeenCalledOnce()
  expect(reveal).toHaveBeenCalledWith('conversation', '')
})
