import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { runtime } from '../../core/runtime/bridge'
import { MODEL_IDLE_MS, MODEL_INTERVAL_MS, ModelCorrectionDraft, type CorrectionTicket, type ModelReplacement } from '../../core/input-correction/model'
import type { Correction, Range } from '../../core/input-correction/engine'

interface Options {
  text: string
  scope: string
  composing: boolean
  disabled: boolean
  enabled: boolean
  blocked: () => Range[]
  textarea: RefObject<HTMLTextAreaElement | null>
  apply: (result: { text: string; edits: Correction[] }) => void
}

export function useModelInputCorrection(options: Options) {
  const latest = useRef(options)
  latest.current = options
  const draft = useRef(new ModelCorrectionDraft())
  const active = useRef(false)
  const typing = useRef(false)
  const ime = useRef(false)
  const alive = useRef(true)
  const lastInput = useRef(0)
  const nextRequest = useRef(0)
  const deferred = useRef<{ ticket: CorrectionTicket; proposals: ModelReplacement[] } | null>(null)
  const [wake, setWake] = useState(0)
  const cancel = () => {
    draft.current.reset(); typing.current = false; ime.current = false; deferred.current = null
  }

  useLayoutEffect(() => { draft.current.update(options.text, options.blocked()) })
  useLayoutEffect(() => { cancel() }, [options.scope])
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; cancel() }
  }, [])

  const apply = (ticket: CorrectionTicket, proposals: ModelReplacement[]) => {
    const current = latest.current
    if (!alive.current || !typing.current || !current.enabled || current.disabled) return
    if (ime.current || current.composing) { deferred.current = { ticket, proposals }; return }
    // React may not have committed a just-received DOM input event yet.
    if (current.textarea.current?.value !== current.text) return
    draft.current.update(current.text, current.blocked())
    const result = draft.current.replacements(ticket, proposals)
    if (!result) return
    draft.current.applied(ticket, result.text, current.blocked())
    current.apply(result)
  }

  useEffect(() => {
    if (!options.enabled || options.disabled) { cancel(); return }
    if (!typing.current || ime.current || options.composing || !options.text) return
    if (deferred.current) {
      const ready = deferred.current; deferred.current = null
      apply(ready.ticket, ready.proposals)
      setWake(value => value + 1)
      return
    }
    if (active.current) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const now = Date.now()
    if (nextRequest.current > now) {
      timer = setTimeout(() => setWake(value => value + 1), nextRequest.current - now)
    } else {
      draft.current.update(options.text, options.blocked())
      const idle = now - lastInput.current >= MODEL_IDLE_MS
      const ticket = draft.current.next(idle)
      if (ticket) {
        active.current = true
        nextRequest.current = now + MODEL_INTERVAL_MS
        const scope = options.scope
        void runtime.correctInput(ticket.input).then(proposals => {
          if (latest.current.scope === scope) apply(ticket, proposals)
        }).catch(() => {
          // Skip failed sentences; sending and local dictionary corrections stay available.
        }).finally(() => {
          active.current = false
          if (alive.current) setWake(value => value + 1)
        })
      } else if (!idle) {
        timer = setTimeout(() => setWake(value => value + 1), MODEL_IDLE_MS - (now - lastInput.current))
      }
    }
    return () => { if (timer) clearTimeout(timer) }
  }, [options.text, options.scope, options.enabled, options.disabled, options.composing, wake])

  return {
    cancel,
    noteInput: () => { typing.current = true; lastInput.current = Date.now() },
    compositionStart: () => { ime.current = true },
    compositionEnd: () => { ime.current = false; typing.current = true; lastInput.current = Date.now() },
  }
}
