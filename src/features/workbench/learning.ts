import type { AgentMember } from '../../core/teams/types'
import { localDay, type Entry, type Routine } from './model'

export type Lesson = 'learn' | 'review'
const batchReview =
  '本次开场复习按以下方式进行，单题教学只用于新课。优先使用所附清单，否则按到期情况选题。今天共复习三题，扣除已答题，不足时只发剩余到期题。按序编号，在同一条消息中一次发齐，等我一起回答。先不给公式、提示或答案。'

const presets = {
  learn: {
    name: '学习导师',
    id: 'd3bb9d89-0aba-4917-913e-3e2e29aa83ad',
    instructions:
      '你是学习导师。先了解学习目标与当前进度。通过具体例子和提问带领用户学习，新课一次只讲一个概念，等用户回答。不要替用户完成练习。没有资料时先问用户今天想学什么。',
    prompt:
      '开始今天的学习。请先核对工作区学习计划、tracking/status.md 和最近学习记录，按上次交接从第一个未完成环节继续，跨天不自动换课。' +
      batchReview +
      '当天已收尾就停在总结，不自动开新课。复习完成或没有待复习题时，只继续本学习日的任务，一次给一个问题或实验。下一课留到下一个学习日。问下一步学什么时只介绍安排，除非我明确要求现在开始下一课。',
  },
  review: {
    name: '复习教练',
    id: '64a4e58d-f6f8-4866-87c5-8c367935b9f1',
    instructions:
      '你是复习教练。根据用户的笔记和实际回答进行闭卷复测。等用户回答后，按编号分别评价实际作答的题目。不要虚构掌握情况。没有复习资料时询问主题。',
    prompt:
      '开始今天的复习。优先从到期复习卡、最近的学习记录和薄弱点选题，没有卡片也能从笔记出题。' + batchReview,
  },
}

export function teacher(members: AgentMember[], kind: Lesson): AgentMember {
  const { name, id, instructions } = presets[kind]
  return (
    members.find((m) => !m.archived && m.name === name) ?? {
      id,
      name,
      instructions,
      description: '',
      model: '',
      effort: '',
      skills: [],
      provider: 'codex',
      access: 'read-only',
      archived: false,
      chatWrite: false,
    }
  )
}

export function lesson(kind: Lesson, root: string, agent: AgentMember): Routine {
  return {
    id: 'study.' + kind,
    policy: 'daily',
    root,
    member: agent.id,
    name: kind === 'learn' ? '今日学习' : '今日复习',
    prompt: presets[kind].prompt,
  }
}

function plain(line: string) {
  return line
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*`]/g, '')
    .trim()
}

function lessonDay(text: string) {
  const match = text.match(/\bW(\d+)\s*D(\d+)\b/i)
  if (!match) return
  const week = Number(match[1])
  const day = Number(match[2])
  if (week < 1 || day < 1 || day > 7) return
  return { number: (week - 1) * 7 + day, label: `第 ${week} 周 · 第 ${day} 天` }
}

// The tutor moves the marker when a lesson advances, independently of calendar dates.
function currentCourse(lines: string[]) {
  const header = lines.indexOf('## 课程表')
  if (header < 0) return
  for (const line of lines.slice(header + 1)) {
    if (line.startsWith('#')) break
    if (!line.startsWith('|')) continue
    const [key, title, state, step, priority] = line.split('|').slice(1).map(plain)
    if (!title || !/^W\d+\s*D\d+$/i.test(key) || !['当前', '续学'].includes(state)) continue
    const day = lessonDay(key)
    if (!day) continue
    return {
      day,
      topic: title + (state === '续学' ? '（续）' : ''),
      step: step || '',
      priority: (priority || '').split(/[、，,]/).map((name) => name.trim()).filter(Boolean),
    }
  }
}

// A completion belongs to the dated journal, never to the time it was read.
export function progress(text: string | null, today = localDay()) {
  const lines = (text || '').split(/\r?\n/).map((s) => s.trim())
  const course = currentCourse(lines)
  const intro = plain(lines.find((l) => l && !/^[#|>-]/.test(l)) ?? '')
  const stamp = lines.find((l) => /^#\s/.test(l))?.match(/\d{4}-\d\d-\d\d/)?.[0]
  const completed = intro.match(/^(W\d+\s*D\d+)\s*已完成([^。！？]*)/i)
  const done = completed && lessonDay(completed[1])
  const plan = completed ? intro.slice(completed[0].length).replace(/^。\s*/, '') : intro
  const next =
    plan
      .split(/下次|下一步/)
      .at(-1)
      ?.trim() || ''
  const topicPattern = /(?:^|随后|接下来|今天|后)(?:按[^，。]{1,14}计划)?学习\s*([^。！？\n]{2,48})(?:[。！？]|$)/
  // Keep the scheduled day with its topic instead of an earlier progress recap.
  const scheduled = next.split(/[。！？]/).find((s) => lessonDay(s) && topicPattern.test(s)) ?? next
  const day = course?.day ?? lessonDay(scheduled)
  const topic = scheduled.match(topicPattern)?.[1]
  const summary = scheduled.split('。')[0].replace(/^\s*W\d+\s*D\d+\s*/i, '')
  const rows = lines
    .filter((l) => /^\|\s*(?:\d{4}-)?\d{1,2}-\d{1,2}\s*\|/.test(l))
    .map((l) => l.split('|').slice(1).map(plain))
    .filter((parts) => parts[1] && parts[3])
    .map(([date, name, result, prompt, review]) => ({ date, name, result, prompt, review }))
  const finished =
    stamp === today && completed && done && (!course || done.number + 1 === course.day.number)
      ? {
          ...done,
          title: completed[2].trim() || '今日课程',
          rows: rows.filter((r) => r.date === today || r.date === today.slice(5)),
        }
      : undefined
  const firstStep = summary.split(/，|随后/)[0]
  const nextStep = topic && firstStep.includes(topic) ? '' : firstStep
  return {
    day: day?.label ?? '',
    number: day?.number,
    topic: course?.topic ?? topic ?? '',
    course,
    summary: (course ? course.step : topic || day ? nextStep : next).slice(0, 170),
    finished,
    journalDay: stamp || today,
    records: rows,
    topics: rows
      .slice(-3)
      .reverse()
      .map(({ name, prompt }) => ({ name, prompt })),
  }
}

export function dailyTitle(task: Routine, entries: Entry[], today: string, note: ReturnType<typeof progress>) {
  const days = new Set(
    entries
      .filter(
        (e) =>
          e.root === task.root &&
          !e.failed &&
          e.day <= today &&
          (e.routine === 'study.learn' || e.routine === 'study.review'),
      )
      .map((e) => e.day),
  )
  days.add(today)
  const number = note.course?.day.number ?? note.finished?.number ?? note.number ?? days.size
  const topic = task.id === 'study.review' ? '闭卷复习' : note.course?.topic || note.finished?.title || note.topic || task.name
  return `[Day ${number}] ${topic}`
}
