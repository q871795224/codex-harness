import './knowledge.css'
import { useState, useRef, useEffect } from 'react'
import { ArrowRight, BookOpen, ChevronRight, CircleCheck, History, MessageCircle, Search, Target } from 'lucide-react'
import type { Exercise, reviewPlan, Topic } from './review'

type Plan = ReturnType<typeof reviewPlan>
function dueText(date: string | undefined, today: string) {
  if (!date) return ''
  if (date === today) return '今天复习'
  if (date < today) return '已到期'
  return date.slice(5).replace('-', '/') + ' 复习'
}
export function DailyReview({
  plan,
  today,
  busy,
  start,
  inspect,
  resume,
  integrated,
}: {
  plan: Plan
  today: string
  busy: boolean
  start: () => void
  inspect: (name: string) => void
  resume: boolean
  integrated: boolean
}) {
  const done = plan.slots.filter((slot) => slot.result).length
  const all = !!plan.slots.length && done === plan.slots.length
  return (
    <section className="km-plan">
      <div className="lh-section">
        <div>
          <h2>
            今日复习
            {plan.slots.length > 0 && (
              <small>
                {done} / {plan.slots.length}
              </small>
            )}
          </h2>
          <p>
            {all
              ? '今天的复测已完成，结果已更新到知识掌握。'
              : plan.session
                ? '接着上次的问题练习，回答后再看讲解。'
                : plan.slots.length
                  ? integrated
                    ? '开始学习时先复习这几题，也可以单独练习。'
                    : '按薄弱程度挑选，一次一道题。'
                  : '暂无到期题目，也可以请教练从笔记出题。'}
          </p>
        </div>
        <button disabled={busy} onClick={start}>
          <MessageCircle size={16} />
          {all ? '回看复习' : resume ? '继续复习' : '开始复习'}
        </button>
      </div>
      {plan.slots.map((slot, i) => {
        const topic = plan.due.find((t) => t.name === slot.name)
        return (
          <button key={slot.name} className="lh-row" onClick={() => inspect(slot.name)}>
            {slot.result ? <CircleCheck size={17} /> : <b>{i + 1}</b>}
            <span>{slot.name}</span>
            <small>{slot.result?.grade ?? (topic ? topic.level + ' · ' + dueText(topic.due, today) : '待作答')}</small>
            <ChevronRight size={15} />
          </button>
        )
      })}
      {plan.due.some((t) => !plan.slots.some((s) => s.name === t.name)) && (
        <button className="quiet km-more" onClick={() => inspect('')}>
          查看全部待复习 · {plan.due.length} <ArrowRight size={14} />
        </button>
      )}
    </section>
  )
}

export function Knowledge({
  topics,
  today,
  initial,
  busy,
  practice,
  open,
}: {
  topics: Topic[]
  today: string
  initial: string | null
  busy: boolean
  practice: (item: Exercise) => void
  open: (id: string) => void
}) {
  const focused = useRef<HTMLElement>(null)
  useEffect(() => {
    if (initial) focused.current?.scrollIntoView?.({ block: 'nearest' })
  }, [initial])
  const [selected, select] = useState(initial)
  const [query, search] = useState('')
  const [filter, choose] = useState(initial === '' ? '待复习' : '全部')
  const filters: Record<string, (t: Topic) => boolean> = {
    全部: () => true,
    待复习: (t) => !!t.due && t.due <= today,
    需巩固: (t) => ['待加强', '提示后答对'].includes(t.level),
    待验证: (t) => t.level === '待验证',
    独立答对: (t) => t.level === '独立答对',
    跨天通过: (t) => t.level === '跨天通过',
  }
  const visible = topics.filter(
    (t) =>
      filters[filter](t) &&
      [t.name, ...t.history.map((r) => r.name)].some((v) => v.toLowerCase().includes(query.trim().toLowerCase())),
  )
  const distribution = new Map<Topic['level'], number>()
  for (const topic of topics) distribution.set(topic.level, (distribution.get(topic.level) ?? 0) + 1)
  const passed = topics.filter((t) => t.level === '独立答对' || t.level === '跨天通过').length
  return (
    <>
      <div className="lh-section">
        <h1>知识掌握</h1>
        {!!topics.length && (
          <label className="km-search">
            <Search size={15} />
            <input aria-label="搜索知识点" placeholder="搜索知识点" value={query} onChange={(e) => search(e.target.value)} />
          </label>
        )}
      </div>
      {!topics.length ? (
        <div className="lh-empty">
          <BookOpen />
          <h2>从第一次练习开始</h2>
          <p>有了学习记录或复习卡片，就能在这里回看表现、按题复测。</p>
        </div>
      ) : (
        <>
          <div className="km-overview">
            <strong>{topics.length} 个知识点</strong>
            <span>
              最近独立答对 {passed} 个
              {topics.some(filters.跨天通过) && `，其中 ${topics.filter(filters.跨天通过).length} 个跨天通过`}
            </span>
            <div className="km-strip" aria-hidden="true">
              {Array.from(distribution, ([level, count]) => (
                <i key={level} style={{ flex: count }} data-level={level} />
              ))}
            </div>
            <details>
              <summary>掌握情况怎么算？</summary>
              <p>
                笔记和卡片自评提供初始判断。同一天有多条笔记时优先显示薄弱点。复测由导师或教练根据回答评价，待加强或提示后答对隔天再练，独立答对
                3 天后再练，连续两次在不同日期独立答对后间隔 7 天。没收到明确评价时保留原记录。
              </p>
            </details>
          </div>
          <div className="km-filters">
            {Object.entries(filters).map(([label, test]) => (
              <button key={label} aria-pressed={filter === label} onClick={() => choose(label)}>
                {label} <small>{topics.filter(test).length}</small>
              </button>
            ))}
          </div>
          {!visible.length && <p>没有匹配的知识点。</p>}
          {visible.map((topic) => {
            const expanded = selected === topic.name
            const latest = topic.current
            return (
              <article key={topic.name} ref={initial === topic.name ? focused : undefined} className="km-topic">
                <button className="km-toggle" aria-expanded={expanded} onClick={() => select(expanded ? null : topic.name)}>
                  <ChevronRight size={15} />
                  <span className="km-label">
                    {topic.name}
                    <small>
                      {latest.source} · {latest.result}
                    </small>
                  </span>
                  <span className="km-level" data-level={topic.level}>
                    {topic.level}
                  </span>
                  <small>{dueText(topic.due, today)}</small>
                </button>
                {expanded && (
                  <div className="km-body">
                    <div className="lh-section">
                      <div>
                        <strong>下次练习</strong>
                        <p>{topic.prompt}</p>
                      </div>
                      <button className="primary" disabled={busy} onClick={() => practice(topic)}>
                        <Target size={16} />
                        立即复测
                      </button>
                    </div>
                    <strong>
                      <History size={15} /> 学习记录
                    </strong>
                    {topic.history.map((r, i) => (
                      <div className="km-evidence" key={i}>
                        <small>
                          {r.day || '复习卡'} · {r.source}
                        </small>
                        <div>
                          {r.name}
                          <p>{r.result}</p>
                        </div>
                        {r.thread && (
                          <button className="quiet" disabled={busy} onClick={() => open(r.thread!)}>
                            {r.tested ? '复测对话' : '当日课程'} <ArrowRight size={13} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </article>
            )
          })}
        </>
      )}
    </>
  )
}
