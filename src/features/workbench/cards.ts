import { localDay } from './model'
export const grades = { 没掌握: 1, 提示后掌握: 2, 独立掌握: 4, 已熟练: 10 }
export type Grade = keyof typeof grades
export function parseCard(path: string, source: string) {
  const text = source.replace(/\r\n/g, '\n')
  const meta = text.match(/^---\n([\s\S]*?)\n---\n/)
  if (!meta) throw new Error('缺少卡片信息')
  const field = (key: string) =>
    meta[1]
      .split('\n')
      .find((line) => line.startsWith(key + ':'))
      ?.slice(key.length + 1)
      .trim()
  let historyLine = -1
  let number = meta[0].split('\n').length - 1
  const sections = new Map<string, string>()
  let heading = ''
  let fence = ''
  for (const line of text.slice(meta[0].length).split('\n')) {
    number++
    const delimiter = line.match(/^\s*(`{3,}|~{3,})/)?.[1]
    if (delimiter && (!fence || delimiter.startsWith(fence))) fence = fence ? '' : delimiter
    if (!fence && /^## (问题|提示|参考答案|易错点|复习记录)\s*$/.test(line)) {
      heading = line.slice(3).trim()
      if (heading === '复习记录') historyLine = number
      if (sections.has(heading)) throw new Error('重复段落 ' + heading)
      sections.set(heading, '')
    } else if (heading) sections.set(heading, sections.get(heading) + line + '\n')
  }
  const part = (name: string) => sections.get(name)?.trim() || ''
  const title = field('title')
  const due = field('nextReview')
  if (
    !title ||
    !due ||
    !/^\d{4}-\d\d-\d\d$/.test(due) ||
    localDay(new Date(due + 'T12:00:00')) !== due ||
    !part('问题') ||
    !part('参考答案') ||
    fence
  )
    throw new Error('请检查标题、复习日、问题、参考答案和代码块')
  return {
    path,
    source,
    historyLine,
    title,
    due,
    question: part('问题'),
    hint: part('提示'),
    answer: part('参考答案'),
    mistakes: part('易错点'),
    history: part('复习记录'),
  }
}
export type Card = ReturnType<typeof parseCard>
export function rate(card: Card, grade: Grade, now = new Date()) {
  const next = new Date(now)
  next.setDate(now.getDate() + grades[grade])
  const line = `- ${localDay(now)} · ${grade} · 下次 ${localDay(next)}`
  let text = card.source.replace(/\r\n/g, '\n').replace(/^nextReview:.*$/m, 'nextReview: ' + localDay(next))
  if (card.historyLine >= 0) {
    const lines = text.split('\n')
    lines.splice(card.historyLine, 0, line)
    text = lines.join('\n')
  } else text = text.trimEnd() + '\n\n## 复习记录\n' + line + '\n'
  return card.source.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text
}
