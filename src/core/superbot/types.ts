import type { Thread } from '../domain/codex'

export const DEFAULT_SUPERBOT_CONFIG: SuperbotRunConfig = { model: 'claude-opus-5-5', thinking_level: 'medium' }
export const SUPERBOT_PREFIX = 'superbot:'
export interface SuperbotRunConfig { reset?: boolean; model?: string | null; thinking_level?: string | null }
export interface SuperbotRelayWorker {
  taskId: string
  outcome: 'reportable' | 'capabilityBlocked' | 'needsInput' | 'quotaOrAuth' | 'unknown' | null
  label: string | null
  repairRequested?: boolean
  reply?: string
  actionPending: boolean
  canRecheck: boolean
  successorThreadId: string | null
}
export interface SuperbotSession {
  harnessRelayParent?: string | null
  harnessRelayWorker?: SuperbotRelayWorker | null
  seatalk_kind?: 'root' | 'thread' | null; seatalk_following?: boolean | null; parent_session_id?: string | null
  id: string; title: string; status: string; read_only: boolean; runtime_id: string | null
  repository_context?: { git: { url: string; base_branch?: string | null }[] } | null
  run_config: SuperbotRunConfig | null; created_at: string; updated_at: string
}
export interface SuperbotModel {
  id: string; label: string; default?: boolean
  thinking?: { supported_levels: { value: string; label: string }[]; default_level?: string }
}
export interface SuperbotReferenceMessage {
  name: string
  role: 'user' | 'assistant'
  text: string
}
export interface SuperbotMessage {
  id: string; role: string; content: string; task_id?: string | null; task_status?: string
  attachments?: { id: string; filename: string; content_type?: string }[]
  created_at: string; failure_reason?: string | null
}
export interface SuperbotQueuedTask { task_id: string; status: string; content?: string; created_at?: string; message_id?: string }
export interface SuperbotCursor { created_at: string; id: string }
export interface SuperbotTaskEvent {
  seq: number; call_id?: string; type: string; tool?: string; content?: string; text?: string
  input?: unknown; output?: unknown; result?: unknown
}
export interface SuperbotSnapshot {
  session: SuperbotSession
  page: { messages: SuperbotMessage[]; has_more: boolean; next_cursor: SuperbotCursor | null }
  pending: { task_id?: string; status?: string; supports_queue?: boolean; can_guide?: boolean; queued_tasks?: SuperbotQueuedTask[] }
  events: SuperbotTaskEvent[]
}
export type SuperbotRequest =
  | { type: 'list'; archived: boolean }
  | { type: 'catalog' }
  | { type: 'create' }
  | { type: 'read'; id: string; before_created_at?: string; before_id?: string }
  | { type: 'send'; id: string; content: string; run_config: SuperbotRunConfig; attachment_paths?: string[]; mode?: 'queue' | 'interject' }
  | { type: 'queuedAction'; id: string; task_id: string; action: 'steer' | 'remove' }
  | { type: 'stop'; id: string; task_id: string }
  | { type: 'rename'; id: string; title: string }
  | { type: 'archive'; id: string; archived: boolean }

export function superbotId(id: string): string { return SUPERBOT_PREFIX + id }
export function remoteSuperbotId(id: string): string {
  if (!id.startsWith(SUPERBOT_PREFIX)) throw new Error('无效的 Superbot 会话')
  return id.slice(SUPERBOT_PREFIX.length)
}
export function superbotThread(session: SuperbotSession, taskId?: string): Thread {
  const worker = session.harnessRelayWorker
  const running = taskId || (worker && !worker.outcome && !worker.successorThreadId)
  return {
    harnessRelayParent: session.harnessRelayParent ?? undefined,
    id: superbotId(session.id), provider: 'superbot', channelSource: session.seatalk_kind ? 'seatalk' : undefined, name: session.title, preview: '', cwd: '',
    createdAt: Date.parse(session.created_at) / 1000, updatedAt: Date.parse(session.updated_at) / 1000,
    recencyAt: Date.parse(session.updated_at) / 1000,
    status: running ? { type: 'active', activeFlags: [] } : { type: 'idle' },
    ephemeral: false, canAcceptDirectInput: !session.read_only && session.status !== 'archived' && !worker?.successorThreadId,
  }
}
export function mergeSuperbotMessages(previous: SuperbotMessage[], incoming: SuperbotMessage[]): SuperbotMessage[] {
  const rows = new Map(previous.map(message => [message.id, message]))
  for (const message of incoming) rows.set(message.id, message)
  return [...rows.values()].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
}
