import type { ApprovalRequest, PendingSteer, SendShortcut, Thread, ThreadDetail } from '../../core/domain/codex'
import { threadTitle } from '../../core/domain/codex'
import { relayNeighbors } from '../navigation/relayTree'
import { pendingAsyncQuestions } from './asyncUserInput'
import { PersistentUserInputCard } from './PersistentUserInputCard'

interface Props {
  parent: Thread
  threads: Thread[]
  approvals: Record<string, ApprovalRequest[]>
  details: Record<string, ThreadDetail>
  activeTurnIds: Record<string, string>
  steers: Record<string, PendingSteer[]>
  sendShortcut: SendShortcut
  onAnswer: (request: ApprovalRequest, decision: unknown) => Promise<void>
}

export function RelayChildQuestions({ parent, threads, approvals, details, activeTurnIds, steers, sendShortcut, onAnswer }: Props) {
  return <>{relayNeighbors(parent, threads).children.map(child => {
    const requests = (approvals[child.id] ?? []).filter(request => request.method === 'item/tool/requestUserInput')
    const detail = details[child.id]
    if (detail) requests.push(...pendingAsyncQuestions(child.id, detail, activeTurnIds[child.id], steers[child.id]))
    if (!requests.length) return null
    return <section key={child.id} aria-label={`来自${threadTitle(child)}的问题`}>
      <strong>{threadTitle(child)} 需要你回答</strong>
      {requests.map(request => <PersistentUserInputCard key={JSON.stringify([request.params.turnId, request.method, request.id])}
        request={request} sendShortcut={sendShortcut} onAnswer={onAnswer} />)}
    </section>
  })}</>
}
