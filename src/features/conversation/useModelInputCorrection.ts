import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { diagnosticErrorCode, runtime } from '../../core/runtime/bridge'
import { MODEL_IDLE_MS, MODEL_INTERVAL_MS, CORRECTION_MODEL, ModelCorrectionDraft, type CorrectionTicket, type ModelReplacement } from '../../core/input-correction/model'
import type { Correction, Range } from '../../core/input-correction/engine'

interface Trace { attemptId: string; threadId: string }
function record(trace: Trace, event: string, reason?: string, context?: Record<string, number | boolean>, durationMs?: number, error?: unknown) {
  void runtime.recordClientDiagnostic({
    area: 'input-correction', level: error === undefined ? 'info' : 'error', event, ...trace,
    model: CORRECTION_MODEL, reason, context, durationMs,
    ...(error === undefined ? {} : { errorCode: diagnosticErrorCode(error) }),
  }).catch(() => undefined)
}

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
  const deferred = useRef<{ ticket: CorrectionTicket; proposals: ModelReplacement[]; trace: Trace } | null>(null)
  const [wake, setWake] = useState(0)
  const cancel = () => {
    if (deferred.current) record(deferred.current.trace, 'result.discarded', 'cancelled')
    draft.current.reset(); typing.current = false; ime.current = false; deferred.current = null
  }

  useLayoutEffect(() => { draft.current.update(options.text, options.blocked()) })
  useLayoutEffect(() => { cancel() }, [options.scope])
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; cancel() }
  }, [])

  const apply = (ticket: CorrectionTicket, proposals: ModelReplacement[], trace: Trace) => {
    const current = latest.current
    const discard = (reason: string) => record(trace, 'result.discarded', reason, { proposalCount: proposals.length })
    if (!alive.current) return discard('unmounted')
    if (current.scope !== trace.threadId) return discard('scope_changed')
    if (!typing.current || !current.enabled || current.disabled) return discard('cancelled_or_disabled')
    if (ime.current || current.composing) { deferred.current = { ticket, proposals, trace }; record(trace, 'result.deferred', 'composing'); return }
    // React may not have committed a just-received DOM input event yet.
    if (current.textarea.current?.value !== current.text) return discard('dom_not_committed')
    draft.current.update(current.text, current.blocked())
    const result = draft.current.replacements(ticket, proposals)
    if (!result) return discard(!ticket.valid ? 'stale_ticket' : proposals.length ? 'validation_rejected' : 'no_edits')
    draft.current.applied(ticket, result.text, current.blocked())
    current.apply(result)
    record(trace, 'result.applied', undefined, { proposalCount: proposals.length, appliedCount: result.edits.length })
  }

  useEffect(() => {
    if (!options.enabled || options.disabled) { cancel(); return }
    if (!typing.current || ime.current || options.composing || !options.text) return
    if (deferred.current) {
      const ready = deferred.current; deferred.current = null
      apply(ready.ticket, ready.proposals, ready.trace)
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
        const trace = { attemptId: crypto.randomUUID(), threadId: options.scope }
        record(trace, 'request.started', undefined, { fragmentChars: ticket.input.text.length, nearbyChars: ticket.input.context.length, idle })
        void runtime.correctInput(ticket.input, trace).then(proposals => {
          record(trace, 'request.completed', undefined, { proposalCount: proposals.length }, Date.now() - now)
          apply(ticket, proposals, trace)
        }).catch((error: unknown) => {
          record(trace, 'request.failed', undefined, undefined, Date.now() - now, error)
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
