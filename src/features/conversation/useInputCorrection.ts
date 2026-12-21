import { useModelInputCorrection } from './useModelInputCorrection'
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { correctInput, moveCorrections, manuallyEditedRanges, type Correction, type Range } from '../../core/input-correction/engine'
import { loadCorrectionSettings, useCorrectionSettings } from '../../core/input-correction/settings'

export function useInputCorrection(text: string, composing: boolean, disabled: boolean, ranges: Range[], textarea: RefObject<HTMLTextAreaElement | null>, apply: (text: string, edits: Correction[], cursor: number) => void, loadSettings = true, scope = '') {
  const settings = useCorrectionSettings()
  const [edits, setEdits] = useState<Correction[]>([])
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [revision, setRevision] = useState(0)
  const previous = useRef(text)
  const pending = useRef(false)
  const pasted = useRef<Correction[]>([])
  const nextPaste = useRef<Range | null>(null)
  const pendingSelection = useRef<{ text: string; start: number; end: number; direction: 'forward' | 'backward' | 'none' } | null>(null)
  const latest = useRef({ apply, ranges, edits })
  latest.current = { apply, ranges, edits }
  const commit = (result: { text: string; edits: Correction[] }, undone?: Correction) => {
    const element = textarea.current
    const selectionStart = element?.selectionStart ?? text.length
    const selectionEnd = element?.selectionEnd ?? selectionStart
    const shift = (position: number) => {
      let offset = 0
      for (const edit of result.edits) {
        const originalStart = edit.start - offset
        if (position <= originalStart) break
        const delta = edit.after.length - edit.before.length
        if (position < originalStart + edit.before.length) return edit.end
        offset += delta
      }
      return position + offset
    }
    let delta = 0
    const changes = result.edits.map((edit) => {
      const end = edit.start - delta + edit.before.length
      const offset = edit.after.length - edit.before.length
      delta += offset
      return { end, offset }
    })
    const move = (entries: Correction[]) => entries.map((entry) => {
      const offset = changes.filter((change) => change.end <= entry.start).reduce((sum, change) => sum + change.offset, 0)
      return { ...entry, start: entry.start + offset, end: entry.end + offset }
    })
    const existing = move(latest.current.edits.filter(edit => edit !== undone))
    pasted.current = move(pasted.current)
    previous.current = result.text
    if (undone) {
      // Protect the restored span like a manual edit, including an undone insertion.
      pasted.current.push({ ...result.edits[0], before: '', after: '' })
      setEdits(existing)
    } else {
      setEdits([...existing, ...result.edits])
      setRevision((value) => value + 1)
    }
    const start = shift(selectionStart)
    pendingSelection.current = { text: result.text, start, end: shift(selectionEnd), direction: element?.selectionDirection ?? 'none' }
    latest.current.apply(result.text, result.edits, start)
  }
  const undo = (edit: Correction) => {
    const { start, end, before, after } = edit
    if (disabled || composing || previous.current !== text || textarea.current?.value !== text
      || !latest.current.edits.includes(edit) || text.slice(start, end) !== after) return
    commit({
      text: text.slice(0, start) + before + text.slice(end),
      edits: [{ start, end: start + before.length, before: after, after: before }],
    }, edit)
    textarea.current.focus()
  }
  useLayoutEffect(() => {
    setEdits([]); pasted.current = []; pending.current = false; nextPaste.current = null
    previous.current = text; pendingSelection.current = null
  }, [scope])
  useLayoutEffect(() => {
    const selection = pendingSelection.current
    if (!selection) return
    pendingSelection.current = null
    // Restore only after React commits the corrected textarea value.
    if (selection.text === text) textarea.current?.setSelectionRange(selection.start, selection.end, selection.direction)
  }, [text, textarea])
  useEffect(() => {
    if (!loadSettings) return
    let disposed = false
    void loadCorrectionSettings().then(() => { if (!disposed) setLoaded(true) }).catch((e) => { if (!disposed) setError(String(e)) })
    return () => { disposed = true }
  }, [loadSettings])
  useEffect(() => {
    if (previous.current !== text) {
      const remaining = moveCorrections(previous.current, text, latest.current.edits)
      const manual = manuallyEditedRanges(previous.current, text, [...latest.current.edits, ...pasted.current])
      pasted.current = [...moveCorrections(previous.current, text, pasted.current), ...manual.map((range) => ({ ...range, before: '', after: '' }))]
      if (nextPaste.current) pasted.current.push({ ...nextPaste.current, before: '', after: '' })
      nextPaste.current = null
      previous.current = text
      latest.current.edits = remaining
      setEdits(remaining)
    }
    if (!text) { pasted.current = []; pending.current = false; return }
    if (!loaded || !pending.current || composing || disabled) return
    const timer = setTimeout(() => {
      if (!pending.current) return
      pending.current = false
      const result = correctInput(text, settings.enabled ? settings.rules : [], settings.quotes, [...latest.current.ranges, ...latest.current.edits, ...pasted.current])
      if (!result.edits.length) return
      commit(result)
    }, 600)
    return () => clearTimeout(timer)
  }, [text, composing, disabled, settings, textarea, loaded, scope])
  // Reconcile the user's edit first. On compositionend the model effect may
  // commit a deferred correction before React renders its new textarea value.
  const model = useModelInputCorrection({
    text, scope, composing, disabled, enabled: loaded && settings.modelEnabled === true,
    blocked: () => [...latest.current.ranges, ...latest.current.edits, ...pasted.current], textarea, apply: commit,
  })
  // Derive ranges for this render too, so highlights never lag a user edit by one frame.
  const visibleEdits = previous.current === text ? edits : moveCorrections(previous.current, text, edits)
  return { edits: visibleEdits, undo, revision, error, cancel: () => { pending.current = false; model.cancel() }, compositionStart: model.compositionStart, compositionEnd: model.compositionEnd, noteInput: () => { pending.current = !nextPaste.current; if (pending.current) model.noteInput() }, notePaste: (start: number, _end: number, content: string) => { pending.current = false; model.cancel(); nextPaste.current = { start, end: start + content.length } } }
}
