// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { ConversationStatsData, ConversationStatsPreferences } from './conversationStatsConfig'
import { ConversationStats } from './ConversationStats'

afterEach(cleanup)
const preferences: ConversationStatsPreferences = { items: [{ id: 'usd', visible: true }] }
const data: ConversationStatsData = {
  turns: [{ id: 'fixture', items: [], status: 'completed', error: null, startedAt: 1, completedAt: 2, durationMs: 1000 }],
  items: [], tokenUsage: null, creditUsage: null, thread: null, workspace: null, taskPlan: null,
}

it('renders unavailable, zero, and positive costs distinctly in the actual footer', () => {
  const { rerender } = render(<ConversationStats {...data} preferences={preferences} costStatus="unavailable" />)
  expect(screen.getByText('费用暂不可用')).toBeTruthy()
  const creditUsage = { creditsMicros: null, nativeUsdMicros: 0, usdMicros: null }
  rerender(<ConversationStats {...data} creditUsage={creditUsage} preferences={preferences} costStatus="ready" />)
  expect(screen.getByText('$0.00')).toBeTruthy()
  rerender(<ConversationStats {...data} creditUsage={{ ...creditUsage, nativeUsdMicros: 1_030_000 }} preferences={preferences} costStatus="ready" />)
  expect(screen.getByText('$1.03')).toBeTruthy()
  expect(screen.queryByText('费用暂不可用')).toBeNull()
})

it('forwards refresh status and the last successful query time to the footer', () => {
  render(<ConversationStats {...data} preferences={preferences} costStatus="error" costUpdatedAt={1000}
    creditUsage={{ creditsMicros: null, nativeUsdMicros: 1_030_000, usdMicros: null }} />)
  expect(screen.getByText('$1.03（待更新）').title).toContain('上次查询')
})

it('keeps new-session footers empty and respects the hidden fee preference', () => {
  const { container, rerender } = render(<ConversationStats {...data} turns={[]} preferences={preferences} costStatus="loading" />)
  expect(container.textContent).toBe('')
  rerender(<ConversationStats {...data} preferences={{ items: [{ id: 'usd', visible: false }] }} costStatus="error" />)
  expect(container.textContent).toBe('')
})
