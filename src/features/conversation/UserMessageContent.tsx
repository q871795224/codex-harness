import { Fragment, useEffect, useId, useState, type ReactNode } from 'react'
import type { MessageReference, ThreadItem } from '../../core/domain/codex'
import { runtime } from '../../core/runtime/bridge'
import { imageSource, MarkdownImage } from '../markdown/MarkdownImage'
import { loadMessageReferences } from './messageReferences'

type MessageImage = { kind: 'local' | 'remote'; value: string; label: string }

export function UserMessageContent({ item, text, cwd, raw = false }: { item: ThreadItem; text: string; cwd: string | null; raw?: boolean }) {
  const [remoteError, setRemoteError] = useState<string | null>(null)
  const [resolved, setResolved] = useState<{ clientId: string; text: string; references: MessageReference[] } | null>(null)
  const [openImage, setOpenImage] = useState<MessageImage | null>(null)
  const previewId = useId()
  const clientId = typeof item.clientId === 'string' ? item.clientId : null
  useEffect(() => {
    if (!clientId) return
    let disposed = false
    void loadMessageReferences(clientId, text).then((references) => {
      if (!disposed) setResolved({ clientId, text, references })
    }).catch(() => { if (!disposed) setResolved(null) })
    return () => { disposed = true }
  }, [clientId, text])

  function imageButton(image: MessageImage) {
    const expanded = openImage?.kind === image.kind && openImage.value === image.value
    return <button type="button" className="reference-chip" title={image.label} aria-expanded={expanded}
      aria-controls={expanded ? previewId : undefined} onClick={() => setOpenImage(expanded ? null : image)}>[{image.label}]</button>
  }

  const references = !raw && resolved?.clientId === clientId && resolved?.text === text ? resolved.references : []
  const parts: ReactNode[] = []
  let cursor = 0
  for (const reference of references) {
    parts.push(text.slice(cursor, reference.start))
    const content = text.slice(reference.start, reference.end)
    if (reference.kind === 'paste') {
      parts.push(<details className="message-paste" key={reference.start}><summary className="reference-chip" title={`${Array.from(content).length} 字符，点击展开`}>[Pasted Content {Array.from(content).length} chars]</summary><div>{content}</div></details>)
    } else if (reference.kind === 'image') {
      const path = reference.path!
      parts.push(<Fragment key={reference.start}>{imageButton({ kind: 'local', value: path, label: fileName(path) })}</Fragment>)
    } else {
      parts.push(<ReferenceLink key={reference.start} path={reference.path!} cwd={cwd} label={reference.kind === 'skill' ? content : `[${fileName(reference.path!)}]`} />)
    }
    cursor = reference.end
  }
  parts.push(text.slice(cursor))
  const imageReferences = references.filter((reference) => reference.kind === 'image')
  let imageIndex = 0
  const attachments = (item.content ?? []).filter((content) => content.type === 'localImage' || content.type === 'image' || content.type === 'mention')
  return <>
    {item.remoteAttachments?.length ? <div className="user-attachments">{item.remoteAttachments.map((file, index) =>
      <button key={index} type="button" className="reference-chip" title="在浏览器查看附件" onClick={() => void runtime.openExternalUrl(file.url).catch(error => setRemoteError(String(error)))}>[{file.name}]</button>
    )}</div> : null}
    {remoteError && <span role="alert" className="reference-open-error">无法打开附件：{remoteError}</span>}
    {text && (raw ? <pre className="raw-response">{text}</pre> : <div>{parts}</div>)}
    {attachments.length > 0 && <div className="user-attachments">{attachments.map((attachment, index) => {
      const path = attachment.type === 'image' ? attachment.url : attachment.path
      if (attachment.type === 'image' || attachment.type === 'localImage') {
        const reference = imageReferences[imageIndex++]
        if (reference && (attachment.type === 'image' || reference.path === path)) return null
      }
      if (attachment.type === 'mention') return <ReferenceLink key={`${path}:${index}`} path={path} cwd={cwd} label={`[${attachment.name}]`} />
      if (attachment.type === 'localImage') return <Fragment key={index}>{imageButton({ kind: 'local', value: path, label: fileName(path) })}</Fragment>
      const source = imageSource(path)
      return <Fragment key={index}>{source?.kind === 'remote'
        ? imageButton({ ...source, label: '图片' })
        : <span className="reference-chip" title="图片">[图片]</span>}</Fragment>
    })}</div>}
    {openImage && <div className="user-image-preview" id={previewId}>
      <MarkdownImage
        key={`${openImage.kind}:${openImage.value}`}
        src={openImage.kind === 'remote' ? openImage.value : undefined}
        localPath={openImage.kind === 'local' ? openImage.value : undefined}
        cwd={cwd ?? undefined}
        alt={openImage.label}
        fallback={openImage.kind === 'local'
          ? <ReferenceLink path={openImage.value} cwd={cwd} label="用系统应用打开" />
          : undefined}
      />
    </div>}
  </>
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path
}

function ReferenceLink({ path, cwd, label }: { path: string; cwd: string | null; label: string }) {
  const [error, setError] = useState<string | null>(null)
  return <>
    <button type="button" className="reference-chip" title={path} onClick={() => {
      setError(null)
      void runtime.openWorkspacePath('goland', cwd ?? '/', path).catch((reason) => setError(String(reason)))
    }}>{label}</button>
    {error && <span role="alert" className="reference-open-error">无法打开文件：{error}</span>}
  </>
}
