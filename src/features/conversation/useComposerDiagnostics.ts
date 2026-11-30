import { useLayoutEffect, useRef, type RefObject } from 'react'
import { runtime } from '../../core/runtime/bridge'

// Never serialize DOM events, data, key values or the editor value. Only these
// fixed categories and numeric/boolean observations may enter the shared log.
const editKinds = new Set([
  'insertText', 'insertCompositionText', 'insertFromComposition', 'deleteCompositionText',
  'insertFromPaste', 'insertFromDrop', 'insertReplacementText', 'insertLineBreak',
  'insertParagraph', 'deleteContentBackward', 'deleteContentForward', 'historyUndo', 'historyRedo',
])

export function useComposerDiagnostics(ref: RefObject<HTMLTextAreaElement>, value: unknown, threadId?: string) {
  const observeValue = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    const editor = ref.current
    if (!editor) return
    const editorId = crypto.randomUUID()
    let lastValue = editor.value
    let composing = false
    let awaitingCommit = false
    let compositionId = 0
    let sequence = 0
    let windowStart = Date.now()
    let count = 0
    let suppressed = 0
    const record = (event: string, details: Record<string, string | number | boolean> = {}) => {
      const observedAtMs = Date.now()
      sequence++
      if (observedAtMs - windowStart >= 10_000) { windowStart = observedAtMs; count = 0 }
      // Bound even unusual event storms. The next accepted entry reports gaps.
      if (count >= 200) { suppressed++; return }
      count++
      const current = editor.value
      void runtime.recordClientDiagnostic({
        level: 'info', area: 'composer-ime', event, threadId,
        context: {
          editorId, sequence, observedAtMs, compositionId, composing,
          focused: editor.ownerDocument.activeElement === editor,
          chars: current.length, selectionStart: editor.selectionStart, selectionEnd: editor.selectionEnd,
          straightQuotes: current.split("'").length - 1,
          leftQuotes: current.split('‘').length - 1,
          rightQuotes: current.split('’').length - 1,
          suppressed, ...details,
        },
      }).catch(() => undefined)
      suppressed = 0
    }
    const onComposition = (event: Event) => {
      const composition = event as CompositionEvent
      if (event.type === 'compositionstart') { composing = true; awaitingCommit = false; compositionId++ }
      if (event.type === 'compositionend') { composing = false; awaitingCommit = true }
      record(event.type, { dataChars: composition.data?.length ?? 0 })
    }
    const onEdit = (event: Event) => {
      const edit = event as InputEvent
      const changed = editor.value !== lastValue
      const trailingCommit = awaitingCommit
      if (event.type === 'input') lastValue = editor.value
      if (event.type === 'input') awaitingCommit = false
      // Ordinary typing stays quiet; record composition and apostrophe-bearing
      // edits, including the final input event after compositionend.
      if (!composing && !trailingCommit && !edit.isComposing && !edit.inputType?.includes('Composition')
        && !/['‘’]/.test(edit.data ?? '')) return
      record(event.type, {
        editKind: editKinds.has(edit.inputType) ? edit.inputType : 'other',
        nativeComposing: Boolean(edit.isComposing), dataChars: edit.data?.length ?? 0,
        changed, prevented: edit.defaultPrevented,
      })
    }
    const onFocus = (event: Event) => record(event.type)
    const onKey = (event: Event) => {
      const key = event as KeyboardEvent
      if (['Enter', 'Escape', 'Tab'].includes(key.key)) {
        record('control-key', { control: key.key, nativeComposing: key.isComposing, webkit229: key.keyCode === 229 })
      }
    }
    const listeners: [string, EventListener][] = [
      ['compositionstart', onComposition], ['compositionupdate', onComposition], ['compositionend', onComposition],
      ['beforeinput', onEdit], ['input', onEdit], ['focus', onFocus], ['blur', onFocus], ['keydown', onKey],
    ]
    for (const [name, listener] of listeners) editor.addEventListener(name, listener)
    observeValue.current = () => {
      if (editor.value === lastValue) return
      record('value.updated', { previousChars: lastValue.length })
      lastValue = editor.value
    }
    record('attached')
    return () => {
      record('detached')
      observeValue.current = null
      for (const [name, listener] of listeners) editor.removeEventListener(name, listener)
    }
  }, [ref, threadId])
  useLayoutEffect(() => { observeValue.current?.() }, [value])
}
