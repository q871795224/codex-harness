import { expect, it } from 'vitest'
import { textInput, type ThreadDetail, type Turn } from '../../core/domain/codex'
import { progress } from './learning'
import { knowledge, gradeQuiz, reviewPlan, reviewPrompt } from './review'
import type { Assessment, Entry } from './model'
import { parseCard } from './cards'

const today = '2027-01-02'
const sample = progress(
  `# 进度 · 2027-01-02
下次先画 HTTPS 建连路径。
|12-22|HTTPS 建连|待补|重画|12-23、25、30|
|12-30|连接复用|独立答对|复述新建路径|01-02|
|12-31|QKV|提示后答对|换一组数|1-1|
|12-31|历史 Q|混淆|比较 K 和 Q|1-1|
|01-01|队列|待验证|推算|01-02|
|01-01|带宽|待复测|估算|01-02|
|01-01|新课|待补|练习|01-03|
|02-30|错误日期|待补|不展示|01-01|`,
  today,
)

const entry: Entry = {
  id: 'lesson',
  day: today,
  root: '/test',
  title: '学习',
  member: 'agent',
  routine: 'study.learn',
  quiz: [{ name: '队列' }, { name: '带宽' }],
}
function graded(day: string, grade: Assessment): Entry {
  return { ...entry, day, quiz: [{ name: '队列', result: { day, grade } }] }
}
it('merges related notes, keeps evidence and schedules at most three due topics across year boundaries', () => {
  const topics = knowledge(sample, [], [], today)
  expect(topics).toHaveLength(5)
  const plan = reviewPlan(topics, [], today, sample.summary)
  expect(plan.due).toHaveLength(4)
  expect(plan.slots.map((s) => s.name)).toEqual(['HTTPS 与连接复用', 'QKV 与注意力计算', '队列'])
  expect(plan.due[0].history.map((e) => e.day)).toEqual(['2026-12-30', '2026-12-22'])
  expect(plan.due[1]).toMatchObject({ level: '待加强', prompt: '比较 K 和 Q', due: '2027-01-01' })
  expect(reviewPlan(topics, [entry], today, '').slots).toEqual(entry.quiz)
  expect(reviewPlan(topics, [{ ...entry, failed: true }], today, '').session).toBeUndefined()
})
it('prefers current evidence and promotes only independent retests on different days', () => {
  const result = (attempts: Entry[]) => knowledge(sample, [], attempts, today).find((t) => t.name === '队列')
  const now = graded(today, '独立答对')
  const before = graded('2027-01-01', '独立答对')
  expect(result([now, now])).toMatchObject({ level: '独立答对', due: '2027-01-05' })
  expect(result([now, before])).toMatchObject({ level: '跨天通过', due: '2027-01-09' })
  expect(result([graded(today, '提示后答对'), now, before])).toMatchObject({ level: '提示后答对', due: '2027-01-03' })
  expect(result([graded(today, '待加强'), now])).toMatchObject({ level: '待加强', due: '2027-01-03' })
})
it('uses card review dates and excludes reference answers from the exercise', () => {
  const card = parseCard('x', '---\ntitle: 传输\nnextReview: 2027-01-02\n---\n## 问题\n如何重试？\n## 参考答案\n不应泄漏')
  const topics = knowledge(progress(null), [card], [], today)
  expect(topics[0].level).toBe('待验证')
  const prompt = reviewPrompt('开始学习', topics, true)
  expect(prompt).toContain('如何重试')
  expect(prompt).not.toContain('不应泄漏')
  expect(prompt).toContain('本会话')
})
function response(
  answer: string,
  verdict: string,
  status: Turn['status'] = 'completed',
): Pick<ThreadDetail, 'items' | 'turns'> {
  const turn: Turn = { id: 't', items: [], status, completedAt: null, startedAt: null, durationMs: null, error: null }
  return {
    turns: [turn],
    items: [
      { turnId: 't', item: { type: 'userMessage', content: [textInput(answer)] } },
      { turnId: 't', item: { type: 'agentMessage', phase: 'final_answer', text: verdict } },
    ],
  }
}
it('recognizes only a completed answer with one in-range verdict and never persists response text', () => {
  const verdict = '复测 2 · 独立答对'
  for (const detail of [
    response('你的角色是复习教练。', verdict),
    response('', verdict),
    response('给点提示', verdict),
    response('跳过', verdict),
    response('answer', verdict, 'failed'),
    response('answer', verdict, 'inProgress'),
    response('answer', '复测 3 · 待加强'),
    response('answer', verdict + '\n' + verdict),
    response('answer', '正确'),
  ]) {
    expect(gradeQuiz(entry, detail)).toBe(entry)
  }
  const updated = gradeQuiz(entry, response('private', 'private\n**' + verdict + '**'))
  expect(updated.quiz).toEqual([{ name: '队列' }, { name: '带宽', result: { grade: '独立答对', day: today } }])
  expect(JSON.stringify(updated)).not.toContain('private')
  expect(gradeQuiz(updated, response('later', '复测 2 · 待加强'))).toBe(updated)
})

it('reserves slots for due handoff topics in order, then fills from the existing queue', () => {
  const topics = knowledge(sample, [], [], today)
  const plan = reviewPlan(topics, [], today, 'HTTPS', ['新课', '带宽变式', '队列', '队列', '无记录'])
  expect(plan.slots.map((slot) => slot.name)).toEqual(['带宽', '队列', 'QKV 与注意力计算'])
  expect(reviewPlan(topics, [entry], today, '', ['带宽']).slots).toEqual(entry.quiz)
})

it('records three distinct verdicts by slot, ignoring commentary and preserving earlier grades', () => {
  const batch: Entry = { ...entry, quiz: [{ name: '甲' }, { name: '乙' }, { name: '丙' }] }
  const detail = response('一起回答三题', '复测 3 · 待加强\n**复测 1 · 独立答对**\n复测 2 · 提示后答对')
  detail.items.push({ turnId: 't', item: { type: 'agentMessage', phase: 'commentary', text: '复测 1 · 待加强' } })
  const graded = gradeQuiz(batch, detail)
  expect(graded.quiz?.map((slot) => slot.result?.grade)).toEqual(['独立答对', '提示后答对', '待加强'])
  expect(gradeQuiz(graded, detail)).toBe(graded)
  expect(batch.quiz?.some((slot) => slot.result)).toBe(false)
})

it('leaves skipped or conflicting slots pending and permits a later partial answer', () => {
  const batch: Entry = { ...entry, quiz: [{ name: '甲' }, { name: '乙' }, { name: '丙' }] }
  const partial = gradeQuiz(batch, response('回答第一和第三题', '复测 1 · 独立答对\n复测 3 · 待加强\n复测 3 · 独立答对'))
  expect(partial.quiz?.map((s) => s.result?.grade)).toEqual(['独立答对', undefined, undefined])
  const next = gradeQuiz(partial, response('只补第三题', '复测 1 · 待加强\n复测 3 · 提示后答对'))
  expect(next.quiz?.map((s) => s.result?.grade)).toEqual(['独立答对', undefined, '提示后答对'])
})
