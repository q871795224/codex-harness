import { ChevronRight } from 'lucide-react'
import type { Card } from './cards'

export function EveningReview({
  cards, today, open,
}: {
  cards: Card[]
  today: string
  open(card: Card): void
}) {
  const reviewed = cards.flatMap((card) => {
    // Newest assessment comes first, including when a card is retried on the desktop.
    const latest = card.history.match(
      /^- (\d{4}-\d\d-\d\d) · (没掌握|提示后掌握|独立掌握|已熟练) · 下次 \d{4}-\d\d-\d\d$/m,
    )
    return latest?.[1] === today ? [{ card, grade: latest[2] }] : []
  })
  if (!reviewed.length) return null
  const weak = reviewed
    .filter(({ grade }) => grade === '没掌握' || grade === '提示后掌握')
    .sort((a, b) => Number(b.grade === '没掌握') - Number(a.grade === '没掌握'))
  return (
    <section className="lh-list lh-recap" aria-label="晚课前">
      <div className="lh-section">
        <div>
          <h2>晚课前</h2>
          <p>今天自评 {reviewed.length} 张，{weak.length} 张需要再讲。自评与导师复测分开记录。</p>
        </div>
      </div>
      {weak.slice(0, 3).map(({ card, grade }) => (
        <button key={card.path} className="lh-row" onClick={() => open(card)}>
          <span>{card.title}</span>
          <small>{grade}</small>
          <ChevronRight size={16} />
        </button>
      ))}
    </section>
  )
}
