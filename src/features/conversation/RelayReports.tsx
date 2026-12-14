import { Bot } from 'lucide-react'

// Mirrors callback_message and TurnReport::callback_summary in relay_sessions.rs.
// Keep ordinary Markdown headings in the reply, including in batched callbacks.
const prefix = 'Harness 路由回调：以下子会话完成了你派出的任务。\n\n'

export function relayReports(text: string) {
  if (!text.startsWith(prefix)) return null
  const body = text.slice(prefix.length)
  const headers = [...body.matchAll(/(?:^|\n\n)## ([^\n]+)\nthreadId: (\S+)\n状态：([^\n]+)\n/g)]
  if (headers[0]?.index !== 0) return null
  return headers.map((header, index) => {
    const [, title, threadId, status] = header
    const provider = threadId.startsWith('superbot:') ? 'SuperBot' : 'Codex'
    const name = title.replace(/^子会话「(.*)」$/, '$1').trim()
    const reply = body.slice(header.index! + header[0].length, headers[index + 1]?.index)
    return { provider, name, status, reply, threadId }
  })
}

export function RelayReports({ reports }: { reports: NonNullable<ReturnType<typeof relayReports>> }) {
  return reports.map(({ provider, name, status, reply, threadId }, index) => (
    <article className="message user-message" key={threadId + ':' + index}>
      <div className="message-label"><Bot size={14} />{name || provider}{name && name !== provider && <small>{provider}</small>}</div>
      <div className="user-bubble">
        <details className="message-paste">
          <summary className="reference-chip">子会话汇报 · {status} · {Array.from(reply).length} 字符</summary>
          <div>{reply}</div>
        </details>
      </div>
    </article>
  ))
}
