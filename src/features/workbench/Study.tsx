import { useState } from 'react'
import { ArrowLeft, Lightbulb } from 'lucide-react'
import { Markdown } from '../markdown/Markdown'
import { grades, type Card, type Grade } from './cards'

export function Review({
  card,
  cwd,
  record,
  count,
  submit,
  busy,
  back,
}: {
  card: Card
  cwd: string
  count: number
  busy: boolean
  back(): void
  record(card: Card, grade: Grade): Promise<void>
  submit?: (answer: string, hint: boolean) => Promise<void>
}) {
  const [answer, setAnswer] = useState('')
  const [hint, setHint] = useState(false)
  const [shown, reveal] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  return (
    <div className="lh-question">
      <button className="quiet" onClick={back}>
        <ArrowLeft size={15} />
        返回卡片列表
      </button>
      <div className="lh-section">
        <h1>{card.title}</h1>
        <small>剩余 {count} 张</small>
      </div>
      <Markdown text={card.question} cwd={cwd} />
      {hint && (
        <section>
          <Markdown text={card.hint} cwd={cwd} />
        </section>
      )}
      <textarea
        aria-label="我的回答"
        rows={4}
        placeholder="先试着回答，也可以口述后翻卡。"
        value={answer}
        onChange={(e) => setAnswer(e.target.value)}
      />
      <div className="lh-actions">
        {card.hint && !shown && (
          <button onClick={() => setHint(true)}>
            <Lightbulb size={15} />
            给点提示
          </button>
        )}
        <button onClick={() => reveal(!shown)}>{shown ? '收起答案' : '查看答案'}</button>
        {submit && (
          <button className="primary" disabled={busy || !answer.trim()} onClick={() => submit(answer, hint)}>
            请教练批改
          </button>
        )}
      </div>
      {shown && (
        <>
          <section>
            <h3>参考答案</h3>
            <Markdown text={card.answer} cwd={cwd} />
            {card.mistakes && (
              <>
                <h3>易错点</h3>
                <Markdown text={card.mistakes} cwd={cwd} />
              </>
            )}
          </section>
          <h3>自评并安排复习</h3>
          <div className="lh-actions">
            {(Object.keys(grades) as Grade[]).map((g) => (
              <button
                key={g}
                disabled={saving}
                onClick={() => {
                  setSaving(true)
                  record(card, g).catch((e) => {
                    setError(String(e))
                    setSaving(false)
                  })
                }}
              >
                {g} · {grades[g]} 天后
              </button>
            ))}
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="lh-error">
          {error}
        </p>
      )}
    </div>
  )
}
