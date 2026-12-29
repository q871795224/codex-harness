import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { toText } from 'hast-util-to-text'
import { runtime } from '../../core/runtime/bridge'
import { MarkdownLink } from './MarkdownLink'
import './jira.css'

type Tree = Extract<Parameters<typeof toText>[0], { type: 'root' | 'element' }>
type Element = Extract<Tree, { type: 'element' }>
type Issue = { key: string; bare: boolean; row?: boolean; first: boolean; message: string }
export const jiraLinks = new WeakMap<Element, Issue>()

const browse = /^https:\/\/jira\.shopee\.io\/browse\/([A-Z][A-Z0-9_]{1,31}-\d{1,12})\/?(?:[?#].*)?$/
const bareKey = /(?<![\w/.-])(?:SPPE|SATOS)-\d{1,12}(?![\w-])/g
const normalize = (text: string) => text.toLowerCase().replace(/[\s\p{P}]/gu, '')

// Work on rendered Markdown nodes so code blocks, URLs and unrelated links stay intact.
export function rehypeJira() {
  return (root: Tree) => {
    const seen = new Set<string>()
    const text = toText(root)
    if (!/[A-Z][A-Z0-9_]+-\d/.test(text)) return
    const message = normalize(text)
    function mark(node: Element, key: string, bare: boolean) {
      jiraLinks.set(node, { key, bare, first: !seen.has(key), message })
      seen.add(key)
    }
    function bareLink(key: string, content: Element['children'][number]): Element {
      const link: Element = {
        type: 'element', tagName: 'a',
        properties: { href: 'https://jira.shopee.io/browse/' + key },
        children: [content],
      }
      mark(link, key, true)
      return link
    }
    function visit(parent: Tree) {
      const children: Element['children'] = []
      for (const child of parent.children) {
        if (child.type === 'text') {
          let start = 0
          for (const match of child.value.matchAll(bareKey)) {
            const key = match[0]
            if (match.index > start) children.push({ type: 'text', value: child.value.slice(start, match.index) })
            children.push(bareLink(key, { type: 'text', value: key }))
            start = match.index + key.length
          }
          if (start) {
            if (start < child.value.length) children.push({ type: 'text', value: child.value.slice(start) })
            continue
          }
        } else if (child.type === 'element') {
          if (child.tagName === 'code') {
            const key = toText(child)
            if (key && key.match(bareKey)?.[0] === key) {
              children.push(bareLink(key, child))
              continue
            }
          } else if (child.tagName === 'a') {
            const href = String(child.properties.href)
            const key = browse.exec(href)?.[1]
            const label = toText(child).trim()
            if (key && (label === key || label === href)) mark(child, key, false)
          } else if (!['pre', 'math', 'svg'].includes(child.tagName)) visit(child)
        }
        if (child.type !== 'doctype') children.push(child)
      }
      if (parent.type === 'element' && ['p', 'li'].includes(parent.tagName)) {
        alignTrailingIssues(children)
      }
      parent.children = children
    }
    visit(root)
  }
}

// A citation run at the end of a paragraph can wrap independently of the sentence.
function alignTrailingIssues(children: Element['children']) {
  let index = children.length - 1
  const rows: Element[] = []
  while (index >= 0) {
    const link = children[index]
    if (link.type !== 'element' || !jiraLinks.has(link)) break
    rows.unshift(link)
    const separator = children[index - 1]
    if (separator?.type !== 'text' || !/^\s*[·、,，|]?\s*$/.test(separator.value)) break
    index -= 2
  }
  if (!rows.length || (rows.length === 1 && children.length !== 1)) return
  for (const row of rows) jiraLinks.get(row)!.row = true
  children.splice(children.length - rows.length * 2 + 1, rows.length * 2 - 1, ...rows)
}

// Each conversation snapshot owns its requests. An older batch can only resolve
// promises in that snapshot, even when the agent finishes mid-query.
function createLookup() {
  const requests = new Map<string, Promise<string>>()
  const queue = new Map<string, (title: string) => void>()
  let running = false

  async function flush() {
    if (running) return
    running = true
    while (queue.size) {
      const keys = [...queue.keys()].slice(0, 40)
      let result: Record<string, string> = {}
      try {
        result = await runtime.jiraSummaries(keys)
      } catch { /* Offline or missing CLI. Keep original text. */ }
      for (const key of keys) {
        queue.get(key)!(result[key] ?? '')
        queue.delete(key)
        if (!result[key]) requests.delete(key)
      }
    }
    running = false
  }

  return (key: string) => {
    if (!requests.has(key)) {
      requests.set(key, new Promise(resolve => queue.set(key, resolve)))
      if (queue.size === 1) setTimeout(flush, 100)
    }
    return requests.get(key)!
  }
}

const JiraLookup = createContext(createLookup())

export function JiraProvider({ threadId, working, children }: {
  threadId?: string | null; working: boolean; children: ReactNode
}) {
  const previous = useRef({ threadId, working })
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (previous.current.threadId === threadId && previous.current.working && !working) {
      setRevision(value => value + 1)
    }
    previous.current = { threadId, working }
  }, [threadId, working])
  const lookup = useMemo(createLookup, [threadId, revision])
  return <JiraLookup.Provider value={lookup}>{children}</JiraLookup.Provider>
}

export function JiraLink({ issue, href, children }: { issue: Issue; href: string; children: ReactNode }) {
  const lookup = useContext(JiraLookup)
  const [title, setTitle] = useState('')
  useEffect(() => {
    let active = true
    void lookup(issue.key).then(value => { if (active) setTitle(value) })
    return () => { active = false }
  }, [issue.key, lookup])
  if (issue.bare && !title) return issue.row ? <span className="jira-row">{children}</span> : <>{children}</>
  const plain = title.replace(/^(?:\[[^\]]+\]\s*)+/, '')
  const append = title && issue.first && !issue.message.includes(normalize(plain || title))
  return <MarkdownLink href={href} className={issue.row ? 'jira-link jira-row' : 'jira-link'} title={title || undefined}>
    <span className="jira-key">{issue.key}</span>{append && <span className="jira-title">（{title}）</span>}
  </MarkdownLink>
}
