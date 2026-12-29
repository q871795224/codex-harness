import { MarkdownImage, imageSource } from './MarkdownImage'
import { createContext, useContext, isValidElement, useMemo, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import { toText } from 'hast-util-to-text'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import './math.css'
import { MarkdownCodeBlock } from './MarkdownCodeBlock'
import { MarkdownBlockquote } from './MarkdownBlockquote'
import { JsonBlock } from './JsonBlock'
import { JiraLink, jiraLinks, rehypeJira } from './JiraLink'
import { MarkdownLink } from './MarkdownLink'
import { markdownUrlTransform } from './markdownUrlTransform'
import { MermaidBlock } from './MermaidBlock'
import { remarkRepairCjkAutolink } from './remarkRepairCjkAutolink'
import { MarkdownTable } from './MarkdownTable'
import { remarkLatexMath } from './remarkLatexMath'

export const MarkdownLocalFilesContext = createContext(true)

export function Markdown({ text, cwd, collapsibleJson = false, jira = false }: { text: string; cwd?: string; collapsibleJson?: boolean; jira?: boolean }) {
  const localFiles = useContext(MarkdownLocalFilesContext)
  const components: Components = useMemo(() => ({
    blockquote: MarkdownBlockquote,
    table: ({ node: _node, ...props }) => <MarkdownTable {...props} />,
    img: ({ src, alt, title }) => !localFiles && imageSource(src ?? '')?.kind === 'local'
      ? <span>{alt || '图片'}（在云端查看）</span>
      : <MarkdownImage key={`${cwd ?? ''}:${src}`} src={src} alt={alt} title={title} cwd={cwd} />,
    pre: collapsibleJson ? ConversationPre : MarkdownPre,
    a: ({ node, ...props }) => {
      const issue = node && jiraLinks.get(node)
      if (issue && props.href) return <JiraLink key={issue.key} issue={issue} href={props.href}>{props.children}</JiraLink>
      const link = <MarkdownLink {...props} cwd={localFiles ? cwd : undefined} />
      const src = props.href ?? ''
      if (!localFiles || !cwd || !isLocalImageLink(src)
        || node?.children.some(child => child.type === 'element' && child.tagName === 'img')) return link
      return <MarkdownImage src={src} alt={node && toText(node)} title={props.title} cwd={cwd} fallback={link} />
    },
  }), [cwd, collapsibleJson, localFiles])
  return <ReactMarkdown remarkPlugins={[remarkGfm, remarkCjkFriendly, remarkMath, remarkLatexMath, remarkRepairCjkAutolink]} rehypePlugins={[...(jira && localFiles ? [rehypeJira] : []), [rehypeKatex, { trust: false }]]} components={components} urlTransform={(url, key, node) => {
    if (key === 'src' && node.tagName === 'img' && imageSource(url)) return url
    if (localFiles && cwd && key === 'href' && node.tagName === 'a' && isLocalImageLink(url)) return url
    return markdownUrlTransform(url, key, node)
  }}>{text}</ReactMarkdown>
}

function isLocalImageLink(url: string): boolean {
  if (url.startsWith('#') || url.startsWith('?')) return false
  const source = imageSource(url)
  return source?.kind === 'local' && /\.(?:png|jpe?g|gif|webp)$/i.test(source.value)
}

function ConversationPre({ children, ...props }: ComponentPropsWithoutRef<'pre'>) {
  const jsonCode = extractCode(children, 'json')
  if (jsonCode !== null) return <JsonBlock code={jsonCode} />
  return <MarkdownPre {...props}>{children}</MarkdownPre>
}

function MarkdownPre({ children, ...props }: ComponentPropsWithoutRef<'pre'>) {
  const mermaidCode = extractCode(children, 'mermaid')
  if (mermaidCode !== null) return <MermaidBlock code={mermaidCode} />
  return <MarkdownCodeBlock {...props}>{children}</MarkdownCodeBlock>
}

function extractCode(children: ReactNode, language: string): string | null {
  if (!isValidElement<{ className?: unknown; children?: ReactNode }>(children)) return null
  if (children.type !== 'code') return null
  const { className, children: codeChildren } = children.props
  if (typeof className !== 'string') return null
  if (!className.split(/\s+/).includes(`language-${language}`)) return null
  return flattenText(codeChildren).replace(/\n$/, '')
}

function flattenText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(flattenText).join('')
  return ''
}
