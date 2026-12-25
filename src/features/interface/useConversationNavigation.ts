import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { InterfaceMode } from './useInterfaceMode'

// Plugin callbacks may outlive the render that registered them. Read the
// current opener on each click and only reveal the latest requested thread.
export function useConversationNavigation(open: (id: string) => Promise<void>) {
  const current = useRef(open)
  current.current = open
  const sequence = useRef(0)
  const [target, setTarget] = useState<{ id: string }>()
  const openThread = useCallback(async (id: string) => {
    const request = ++sequence.current
    await current.current(id)
    if (request === sequence.current) setTarget({ id })
  }, [])
  return { openThread, target }
}

export function useRevealConversation(
  target: { id: string } | undefined,
  selected: string | null,
  owned: ReadonlySet<string> | undefined,
  reveal: (mode: InterfaceMode, chatId: string) => void,
) {
  const handled = useRef<typeof target>()
  useLayoutEffect(() => {
    if (!target || !owned || handled.current === target) return
    handled.current = target
    if (target.id !== selected) return
    if (owned.has(target.id)) reveal('team', target.id)
    else reveal('conversation', '')
  }, [target, selected, owned, reveal])
}
