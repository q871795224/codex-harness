// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { parseCard, rate, type Grade } from './cards'
import { EveningReview } from './EveningReview'

afterEach(cleanup)
const today = '2026-12-30'
function card(title: string, grades: Grade[] = []) {
  const source = ['---', 'title: ' + title, 'nextReview: ' + today, '---', '## 问题', '问', '## 参考答案', '答', '## 复习记录', ''].join('\n')
  return grades.reduce((c, g) => parseCard(title, rate(c, g, new Date(today + 'T12:00:00'))), parseCard(title, source))
}

it('does not claim progress for a due card or a prior day', () => {
  render(<EveningReview today="2026-12-31" cards={[card('一'), card('二', ['没掌握'])]} open={vi.fn()} />)
  expect(screen.queryByRole('region')).toBeNull()
})

it('counts each rated card once, prioritizes missed cards and opens without grading', () => {
  const open = vi.fn()
  const missed = card('容量', ['没掌握'])
  const cards = [card('连接', ['提示后掌握']), card('内存', ['没掌握','独立掌握']), missed, card('新题')]
  render(<EveningReview today={today} cards={cards} open={open} />)
  expect(screen.getByText(/今天自评 3 张，2 张需要再讲/)).toBeTruthy()
  expect(screen.queryByText('内存')).toBeNull()
  expect(open).not.toHaveBeenCalled()
  fireEvent.click(screen.getAllByRole('button')[0])
  expect(open).toHaveBeenCalledWith(missed)
})
