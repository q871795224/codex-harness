import type { AgentMember } from '../../core/teams/types'
import type { Routine } from './model'

export type Lesson = 'learn' | 'review'
const presets = {
  learn: {
    name: '学习导师',
    id: 'd3bb9d89-0aba-4917-913e-3e2e29aa83ad',
    instructions:
      '你是学习导师。先了解学习目标与当前进度。通过具体例子和提问带领用户学习，一次只讲一个概念，等用户回答。不要替用户完成练习。没有资料时先问用户今天想学什么。',
    prompt:
      '开始今天的学习。请依据工作区学习计划和最近记录，接着上次进度带我学。跳过今天已完成的复习，先给我一个具体的问题或实验，等我回答。',
  },
  review: {
    name: '复习教练',
    id: '64a4e58d-f6f8-4866-87c5-8c367935b9f1',
    instructions:
      '你是复习教练。根据用户的笔记和实际回答进行闭卷复测。一次一题，等用户作答，再讲明原因并用变式验证。不要虚构掌握情况。没有复习资料时询问主题。',
    prompt:
      '开始今天的复习。优先从到期复习卡、最近的学习记录和薄弱点选题，没有卡片也能从笔记出题。一次只问一道，先不要给提示和答案。',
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

// A plain Markdown journal still works without week/day notation or the optional review table.
export function progress(text: string | null) {
  const lines = (text || '').split(/\r?\n/).map((s) => s.trim())
  const intro = plain(lines.find((l) => l && !/^[#|>-]/.test(l)) ?? '')
  const next = intro.split(/下次|下一步/).at(-1) || ''
  const day = next.match(/\bW(\d+)\s*D(\d+)/i)
  const topic = next.match(/(?:^|随后|接下来|今天)(?:按[^，。]{1,14}计划)?学习\s*([^。！？\n]{2,40})(?:[。！？]|$)/)?.[1]
  const rows = lines
    .filter((l) => /^\|\s*(?:\d{4}-)?\d{1,2}-\d{1,2}\s*\|/.test(l))
    .map((l) => l.split('|').slice(1).map(plain))
    .filter((parts) => parts[1] && parts[3])
  return {
    day: day ? `第 ${Number(day[1])} 周 · 第 ${Number(day[2])} 天` : '',
    topic: topic || '',
    summary: (topic ? next.split('。')[0].replace(/^\s*W\d+\s*D\d+\s*/i, '') : intro).slice(0, 170),
    topics: rows
      .reverse()
      .slice(0, 3)
      .map((parts) => ({ name: parts[1], prompt: parts[3] })),
  }
}
