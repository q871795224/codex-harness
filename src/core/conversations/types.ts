import type { QuestionEvent } from '../questions/types'
import type { Turn } from '../domain/codex'

export interface TurnCompletedEvent {
  threadId: string
  turnId: string
  title: string
  status: Turn['status']
  errorMessage?: string
  relayDispatchOnly?: boolean
  relayParentId?: string
}

export interface ConversationService {
  onUserInputRequested(listener: (event: QuestionEvent) => void): () => void
  onTurnCompleted(listener: (event: TurnCompletedEvent) => void): () => void
  /** User submitted input (including queued input); selection alone does not emit. */
  onMessageSubmitted(listener: (threadId: string) => void): () => void
  openThread(threadId: string): Promise<void>
}
