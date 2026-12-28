export type AsyncWaitTarget =
  | { type: 'custom' }
  | { type: 'sleep'; wakeAt: number }
  | { type: 'gitlabCi'; project: string; pipeline: number; sha: string }
  | { type: 'gitlabMergeReady'; project: string; mergeRequests: { iid: number; sha: string; targetBranch: string }[] }
  | { type: 'githubCi'; repo: string; pr: number; sha: string }
  | { type: 'sdp'; service: string; environment: string; callback: string; sha: string; tasks: string[] }
  | { type: 'seatalk'; reference: string; after: string; excludeSender: string }
  /** 路由会话的子会话回调，只由 Harness 内部创建。 */
  | { type: 'session'; threadId: string; turnId: string }
export interface CreateAsyncWait {
  id: string
  threadId: string
  title: string
  continuation: string
  condition?: string
  checkerPath?: string
  target?: AsyncWaitTarget
}
export interface AsyncWaitTask {
  displayLabel?: string
  id: string
  threadId: string
  title: string
  continuation: string
  condition?: string
  cwd: string
  status: 'awaitingApproval' | 'notified' | 'waiting' | 'ready' | 'paused' | 'expired' | 'dispatching' | 'uncertain' | 'delivered' | 'cancelled' | 'closed'
  target?: AsyncWaitTarget
  relayParentTurnId?: string
  approved?: boolean
  checkerSource?: string | null
  draftStaged?: boolean
  revision: number
  createdAt: number
  updatedAt: number
  deadline: number
  nextCheckAt: number
  lastCheckedAt: number | null
  failures: number
  summary: string
  lastObservation: string | null
  deliveryFailures: number
  nextDeliveryAt: number
  turnId: string | null
  deliveryId: string | null
}
export type AsyncWaitAction = 'check' | 'pause' | 'resume' | 'cancel' | 'acknowledge'
export interface AsyncWaitSnapshot { data: AsyncWaitTask[]; schedulerError: string | null }
