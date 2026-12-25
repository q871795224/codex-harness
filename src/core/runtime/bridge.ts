import type { ModelCorrectionInput, ModelReplacement } from '../input-correction/model'
import { approvalRequestFromSnapshot } from '../claude/approvalState'
import type { DesktopAssistantOperations, DesktopAssistantRequest, DesktopAssistantSnapshot } from '../desktop-pet/assistantTypes'
import { nativeSeaTalkUrl } from '../domain/seatalkLinks'
import type { DesktopPetLayout } from '../desktop-pet/types'
import type { DesktopPetActivity, DesktopPetCatalog, DesktopPetHitBounds, DesktopPetOpenTarget, DesktopPetSnapshot, DesktopPetStatus, PetKey } from '../desktop-pet/types'
import type { MessageLocator } from '../domain/messageLocator'
import type { SuperbotReferenceMessage, SuperbotRequest, SuperbotRelayWorker } from '../superbot/types'
import type { RouterSummary, RouterSummaryClaim, RouterPromptInput, RouterPrompt, RouterCorrection, RouterFeedbackPage, DecisionPrompt, DecisionResult } from '../workspace-router/types'
import type { CreateAsyncWait, AsyncWaitTask, AsyncWaitAction, AsyncWaitSnapshot } from '../async-waits/types'
import type { ApprovalRequest } from '../domain/codex'
import type { QuestionLocator, QuestionNotification } from '../questions/types'
import type { TeamDocument } from '../teams/types'
import type { ResumeThreadResponse as CodexResumeThreadResponse } from './appServerClient'
import type { MemoryCatalog, MemorySaveInput, SavedMemory, MemoryDomainSettings } from '../memory/types'
import type { ThreadProjectBinding } from '../project-docs/types'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { open } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import {
  textInput,
  type AppServerEvent,
  type JsonObject,
  type RuntimeVersions,
  type Thread,
  type ThreadCreditUsage,
  type ThreadCostSnapshot,
  type ThreadUiState,
  type Turn,
  type Workspace,
} from '../domain/codex'
import { parseThreadCreditUsage } from '../domain/codex'
import { threadCreditUsageDiagnostic } from './threadCreditUsage'
import type { AgentRun, ThreadInspection } from '../agent-runs/types'
import type { LocalConnectorHealth, LocalConnectorMessage, LocalConnectorSendInput } from '../local-connectors/types'
import type { JevRequest, JevResponse, JevStatus } from '../domain/jev'
import type { RadarModelTable } from '../codex-radar/types'
import type { QuickCommandId, QuickCommandResult } from '../quick-commands/types'
import type { ReleaseCommandInfo, ReleaseRunStatus } from '../release-command/types'
import type { SystemNotificationClick, SystemNotificationInput } from '../notifications/types'
import type { PluginInstanceRecord, PluginScope } from '../../extensions/types'
import type { HarnessFileTree } from '../harness-files/types'
import type { UsageSnapshot } from '../usage/types'
import type { ApiSendInput, ApiSendResponse, ApiWorkbenchState } from '../api-workbench/types'
import type { TerminalEvent, TerminalSessionInfo } from '../terminal/types'
import type { WorkspaceAppId, WorkspaceDeliveryContext } from '../app-launcher/types'
import type { CodexUpdateStage, CodexUpdateStatus } from '../codex-update/types'
import type { AnalyticsCosts, AnalyticsThreadUsage, CodexAnalyticsCounterMode, CodexAnalyticsCounterStatus, CodexAnalyticsQuery, CodexAnalyticsSnapshot } from '../codex-analytics/types'
import type { ClaudePendingApproval, ClaudeSkill, ClaudeFileMatch, ClaudeNativeAgent, ClaudeAdapterEvent, ClaudeContextUsage, ClaudeModel, ClaudeRuntimeStatus, ClaudeSessionHistory, ClaudeSessionInput, ClaudeSessionRecord, ClaudeTransportEvent, ClaudeTurnStartInput } from '../claude/types'
import type { ProjectDocSnapshot, ProjectDocWriteOutcome, ProjectMeta, ProjectVersion } from '../../features/project-doc/types'
import type { ProjectDocProposal } from '../project-docs/types'
import type { SectionKey } from '../../features/project-doc/document'
import { createThreadPermissionRequest } from './threadPermissions'
import { createThreadModelSettingsRequest } from './threadModelSettings'
import type { ManagementRequest } from '../management/types'
import type { OnboardingCommit, OnboardingReceipt, StoredOnboardingRequest } from '../project-onboarding/types'
import type { WorkspaceUsage } from '../domain/workspaceUsage'

const requestWithThreadModels = createThreadModelSettingsRequest({
  request: (method, params) => invoke('app_server_request', { method, params }),
  read: (key) => invoke<string | null>('get_app_state', { key }),
  write: (key, value) => invoke<void>('set_app_state', { key, value }),
})

const requestWithThreadPermissions = createThreadPermissionRequest({
  request: requestWithThreadModels,
  read: (key) => invoke<string | null>('get_app_state', { key }),
  write: (key, value) => invoke<void>('set_app_state', { key, value }),
})

interface PluginInstanceDto {
  instanceId: string
  pluginId: string
  scopeKind: PluginScope['kind']
  scopeKey: string | null
  enabled: boolean
  config: Record<string, unknown>
  createdAt: number
  updatedAt: number
}

export interface PersistedComposerDraftRecord {
  conversationId: string
  draft: unknown
  updatedAt: number
}

export type DiagnosticErrorCode =
  | 'no_rollout_found'
  | 'timeout'
  | 'connection_failed'
  | 'response_too_large'
  | 'permission_denied'
  | 'request_failed'
  | 'unhandled_error'

export interface ClientDiagnostic {
  level: 'error' | 'info'
  area: string
  event: string
  context?: JsonObject
  method?: string
  threadId?: string
  errorCode?: DiagnosticErrorCode
  durationMs?: number
  attemptId?: string
  stage?: string
  generatorThreadId?: string
  trigger?: string
  model?: string
  effort?: string
  reason?: string
  sourceChars?: number
  generatedChars?: number
  accepted?: boolean
  status?: string
}

export function diagnosticErrorCode(error: unknown): DiagnosticErrorCode {
  const message = error instanceof Error ? error.message : String(error)
  const normalized = message.toLowerCase()
  if (message.includes('响应过大') || normalized.includes('message too long')) return 'response_too_large'
  if (normalized.includes('no rollout found')) return 'no_rollout_found'
  if (normalized.includes('timeout') || message.includes('超时')) return 'timeout'
  if (normalized.includes('connection') || message.includes('连接') || normalized.includes('socket')) return 'connection_failed'
  if (normalized.includes('permission') || message.includes('权限')) return 'permission_denied'
  return 'request_failed'
}

export type CompassApi = 'chatCompletions' | 'responses'

export interface RelayParentPromptSettings {
  prompt: string
  defaultPrompt: string
  tools: { type: 'function'; name: string; description: string; inputSchema: JsonObject }[]
}

export interface RelayDispatchPrompt {
  superbotPrefix: string
  codexInstructions: string
  preferences: string
}

export interface RelayDispatchPromptSettings {
  prompt: RelayDispatchPrompt
  defaults: RelayDispatchPrompt
  preferencesHeading: string
  codexHandoffPreview: string
  callbackPreview: { single: string; batch: string; replyLimitChars: number }
}

export const runtime = {
  correctInput: (input: ModelCorrectionInput, diagnostic?: { attemptId: string; threadId: string }) => invoke<ModelReplacement[]>('input_correction', { input, ...diagnostic }),
  projectOnboardingRequests: () => invoke<StoredOnboardingRequest[]>('project_onboarding_requests'),
  projectDocPendingOnboardings: () => invoke<Array<OnboardingReceipt & {requestId: string; threadId: string; name: string}>>('project_doc_pending_onboardings'),
  projectDocCommitOnboarding: (input: OnboardingCommit) => invoke<OnboardingReceipt>('project_doc_commit_onboarding', { input }),
  projectDocFinishOnboarding: (requestId: string, threadId: string, workspaceRoot: string) => invoke<string>('project_doc_finish_onboarding', { requestId, threadId, workspaceRoot }),
  routerFeedback: (offset = 0, limit = 20) => invoke<RouterFeedbackPage>('workspace_router_feedback', { offset, limit }),
  routerCorrections: () => invoke<RouterCorrection[]>('workspace_router_corrections'),
  routerSummaries: (roots: string[]) => invoke<RouterSummary[]>('workspace_router_summaries', { roots }),
  claimRouterSummary: (root: string, checkoutRoot: string, checkNow = false) => invoke<RouterSummaryClaim | null>('workspace_router_summary_claim', { root, checkoutRoot, ...(checkNow ? { checkNow: true } : {}) }),
  finishRouterSummary: (root: string, lease: string, description: string | null) => invoke<void>('workspace_router_summary_finish', { root, lease, description }),
  buildRouterPrompt: (input: RouterPromptInput) => invoke<RouterPrompt>('workspace_router_build_prompt', { input }),
  prepareDecisionPrompt: (input: RouterPromptInput) => invoke<DecisionPrompt>('workspace_router_prepare_decision', { input }),
  evaluateRouterDecision: (input: RouterPromptInput) => invoke<DecisionResult>('workspace_router_decision', { input }),
  compassHasKey: () => invoke<boolean>('compass_has_key'),
  saveCompassKey: (apiKey: string) => invoke<void>('compass_save_key', { apiKey }),
  saveCompassModel: (model: string) => invoke<string>('compass_save_model', { model }),
  probeCompass: (api: CompassApi) => invoke<void>('compass_probe', { api }),
  assistantWorkspaceDirectory: () => invoke<string>('assistant_workspace_directory'),
  relayParentPromptSettings: () => invoke<RelayParentPromptSettings>('relay_parent_prompt_settings'),
  saveRelayParentPrompt: (prompt: string | null) => invoke<RelayParentPromptSettings>('relay_save_parent_prompt', { prompt }),
  relayDispatchPromptSettings: () => invoke<RelayDispatchPromptSettings>('relay_dispatch_prompt_settings'),
  saveRelayDispatchPrompt: (prompt: RelayDispatchPrompt) => invoke<RelayDispatchPromptSettings>('relay_save_dispatch_prompt', { prompt }),
  relayWorkspaceDirectory: () => invoke<string>('relay_workspace_directory'),
  relayChildIds: (threadId: string) => invoke<string[]>('relay_child_ids', { threadId }),

  routerWorkspaceDirectory: () => invoke<string>('workspace_router_directory'),
  routerGeneralDirectory: () => invoke<string>('workspace_router_general_directory'),
  reviewAsyncWait: (id: string, revision: number, approve: boolean) => invoke<AsyncWaitTask>('async_wait_review', { id, revision, approve }),
  stageAsyncWaitDraft: (id: string) => invoke<AsyncWaitTask>('async_wait_stage_draft', { id }),
  listAsyncWaits: () => invoke<AsyncWaitSnapshot>('async_wait_list'),
  createAsyncWait: (input: CreateAsyncWait) => invoke<AsyncWaitTask>('async_wait_create', { input }),
  asyncWaitAction: (id: string, action: AsyncWaitAction) => invoke<AsyncWaitTask>('async_wait_action', { id, action }),
  listenAsyncWaits: (handler: () => void) => listen('async-waits:changed', handler),
  listenAsyncWaitStarted: (handler: (event: { threadId: string; turnId: string }) => void) => listen<{ threadId: string; turnId: string }>('async-waits:started', (event) => handler(event.payload)),
  listenManagementRequests(handler: (request: ManagementRequest) => void): Promise<() => void> {
    return listen<ManagementRequest>('management:request', (event) => handler(event.payload))
  },
  managementReady(ready: boolean): Promise<void> {
    return invoke<void>('management_ready', { ready })
  },
  managementRespond(requestId: string, result?: unknown, error?: string): Promise<void> {
    return invoke<void>('management_respond', { requestId, result: result ?? null, error: error ?? null })
  },
  registerWorkspace(path: string): Promise<Workspace> {
    return invoke<Workspace>('register_workspace', { path })
  },
  teamReadDocument(key: string): Promise<TeamDocument> {
    return invoke<TeamDocument>('team_read_document', { key })
  },
  teamWriteDocument(key: string, expectedRevision: number, content: string): Promise<TeamDocument> {
    return invoke<TeamDocument>('team_write_document', { key, expectedRevision, content })
  },
  memoryDomainSettings(): Promise<MemoryDomainSettings> {
    return invoke<MemoryDomainSettings>('memory_domain_settings')
  },

  memoryCreateDomain(name: string): Promise<void> {
    return invoke<void>('memory_create_domain', { name })
  },

  memoryDeleteDomain(name: string): Promise<void> {
    return invoke<void>('memory_delete_domain', { name })
  },

  memorySetDomainBinding(workspaceRoot: string | null, domain: string, linked: boolean): Promise<void> {
    return invoke<void>('memory_set_domain_binding', { workspaceRoot, domain, linked })
  },

  memoryCatalog(cwd: string): Promise<MemoryCatalog> {
    return invoke<MemoryCatalog>('memory_catalog', { cwd })
  },

  memorySave(input: MemorySaveInput): Promise<SavedMemory[]> {
    return invoke<SavedMemory[]>('memory_save', { input })
  },

  async request<T>(method: string, params: JsonObject = {}): Promise<T> {
    const started = performance.now()
    try {
      return await requestWithThreadPermissions<T>(method, params)
    } catch (error) {
      void invoke<void>('record_client_diagnostic', {
        diagnostic: {
          level: 'error',
          area: 'frontend',
          event: 'app-server-request.failed',
          method,
          errorCode: diagnosticErrorCode(error),
          durationMs: Math.round(performance.now() - started),
        } satisfies ClientDiagnostic,
      }).catch(() => undefined)
      throw error
    }
  },

  relaySuperbotAction(threadId: string, taskId: string, action: 'continue' | 'codex' | 'recheck' | 'forward' | 'repair' | 'preview', message?: string): Promise<SuperbotRelayWorker> {
    return invoke('relay_superbot_action', { threadId, taskId, action, message: message ?? null })
  },
  saveSuperbotReference(locator: MessageLocator, message: SuperbotReferenceMessage) {
    return invoke<void>('superbot_message_reference', { locator, message })
  },
  readSuperbotReference(locator: MessageLocator) {
    return invoke<SuperbotReferenceMessage>('superbot_message_reference', { locator, message: null })
  },
  superbotRequest<T>(request: SuperbotRequest): Promise<T> {
    return invoke<T>('superbot_request', { request })
  },

  claudeRuntimeStatus(): Promise<ClaudeRuntimeStatus> {
    return invoke<ClaudeRuntimeStatus>('claude_runtime_status')
  },

  listClaudeSkills(cwd: string): Promise<{ data: ClaudeSkill[] }> {
    return this.claudeRequest('provider/skills', { cwd })
  },

  searchClaudeFiles(cwd: string, query: string): Promise<{ files: ClaudeFileMatch[] }> {
    return this.claudeRequest('provider/files', { cwd, query })
  },

  claudeRequest<T>(method: string, params: JsonObject = {}): Promise<T> {
    return invoke<T>('claude_runtime_request', { method, params })
  },

  listClaudeSessions(archived = false): Promise<ClaudeSessionRecord[]> {
    return invoke<ClaudeSessionRecord[]>('list_claude_sessions', { archived })
  },

  upsertClaudeSession(input: ClaudeSessionInput): Promise<ClaudeSessionRecord> {
    return invoke<ClaudeSessionRecord>('upsert_claude_session', { input })
  },

  forkClaudeHistory(sessionId: string, cwd: string, providerSessionId: string, upToMessageId: string): Promise<{ sessionId: string }> {
    return this.claudeRequest('session/fork', { sessionId, cwd, providerSessionId, upToMessageId })
  },

  readClaudeHistory(sessionId: string, cwd: string, providerSessionId: string): Promise<ClaudeSessionHistory> {
    return this.claudeRequest<ClaudeSessionHistory>('session/history', { sessionId, cwd, providerSessionId })
  },

  listClaudeAgents(sessionId: string, cwd: string, providerSessionId?: string): Promise<{ agents: ClaudeNativeAgent[] }> {
    return this.claudeRequest('session/agents', { sessionId, cwd, ...(providerSessionId ? { providerSessionId } : {}) })
  },

  readClaudeAgentHistory(sessionId: string, cwd: string, agentId: string, providerSessionId?: string): Promise<ClaudeSessionHistory> {
    return this.claudeRequest('session/agentHistory', { sessionId, cwd, agentId, ...(providerSessionId ? { providerSessionId } : {}) })
  },

  stopClaudeAgent(sessionId: string, agentId: string): Promise<void> {
    return this.claudeRequest('session/stopAgent', { sessionId, agentId })
  },

  discardClaudeSessionDraft(sessionId: string): Promise<boolean> {
    return invoke<boolean>('discard_claude_session_draft', { sessionId })
  },

  setClaudeSessionArchived(sessionId: string, archived: boolean): Promise<void> {
    return invoke<void>('set_claude_session_archived', { sessionId, archived })
  },

  startClaudeTurn(input: ClaudeTurnStartInput): Promise<{ accepted: boolean; providerMessageId?: string }> {
    return this.claudeRequest('turn/start', input as unknown as JsonObject)
  },

  listClaudeModels(cwd: string): Promise<{ models: ClaudeModel[]; warning?: string }> {
    return this.claudeRequest<{ models: ClaudeModel[]; warning?: string }>('provider/models', { cwd })
  },

  readClaudeContext(sessionId: string, cwd: string, providerSessionId: string | null): Promise<ClaudeContextUsage | null> {
    return this.claudeRequest<ClaudeContextUsage | null>('session/context', { sessionId, cwd, ...(providerSessionId ? { providerSessionId } : {}) })
  },

  readClaudeSessionStatus(sessionId: string, cwd?: string): Promise<{ active: boolean; turnId: string | null; lastTurnStatus: string | null; lastResult: string; usage: unknown; costUsd: number | null }> {
    return this.claudeRequest('session/status', { sessionId, ...(cwd ? { cwd } : {}) })
  },

  readLastClaudeAgentMessage(sessionId: string): Promise<string> {
    return this.claudeRequest<{ text: string }>('session/readLastMessage', { sessionId }).then((result) => result.text)
  },

  interruptClaudeTurn(sessionId: string): Promise<void> {
    return this.claudeRequest<void>('turn/interrupt', { sessionId })
  },

  stopClaudeSession(sessionId: string): Promise<void> {
    return this.claudeRequest<void>('session/stop', { sessionId })
  },

  answerClaudeApproval(requestId: string, allow: boolean, updatedInput?: Record<string, unknown>): Promise<{ resolvedSeq?: number }> {
    return this.claudeRequest<{ resolvedSeq?: number }>('approval/respond', { requestId, allow, ...(updatedInput ? { updatedInput } : {}) })
  },

  listenClaudeEvents(handler: (event: ClaudeAdapterEvent) => void): Promise<() => void> {
    return listen<ClaudeAdapterEvent>('claude:event', (event) => handler(event.payload))
  },

  listenClaudeTransport(handler: (event: ClaudeTransportEvent) => void): Promise<() => void> {
    return listen<ClaudeTransportEvent>('claude:transport', (event) => handler(event.payload))
  },

  async readThreadCreditUsage(threadId: string, trace?: { attemptId: string; trigger: string }): Promise<ThreadCreditUsage | null> {
    const started = performance.now()
    const diagnostic = { area: 'codex-cost', method: 'account/usage/read', threadId, ...trace }
    const log = (entry: ClientDiagnostic) => { void this.recordClientDiagnostic(entry).catch(() => undefined) }
    log({ ...diagnostic, level: 'info', event: 'read.started' })
    try {
      const response = await this.request<unknown>('account/usage/read', { threadId })
      const usage = parseThreadCreditUsage(response)
      log({ ...diagnostic, level: 'info', event: 'read.completed', durationMs: Math.round(performance.now() - started),
        context: threadCreditUsageDiagnostic(response, usage) })
      return usage
    } catch (error) {
      log({ ...diagnostic, level: 'error', event: 'read.failed', durationMs: Math.round(performance.now() - started), errorCode: diagnosticErrorCode(error) })
      throw error
    }
  },

  async readThreadCost(threadId: string): Promise<ThreadCostSnapshot | null> {
    // A failed/empty read still retrieves the durable observation as stale.
    const usage = await this.readThreadCreditUsage(threadId).catch(() => null)
    const snapshot = await invoke<ThreadCostSnapshot | null>('retain_thread_cost', {
      threadId,
      nativeUsdMicros: usage?.nativeUsdMicros ?? null,
      estimatedUsdMicros: usage?.usdMicros ?? null,
    })
    void this.recordClientDiagnostic({ area: 'codex-cost', level: 'info', event: 'snapshot.applied', threadId,
      context: { usdMicros: snapshot?.usdMicros ?? null, estimated: snapshot?.estimated ?? null,
        stale: snapshot?.stale ?? null, observedAt: snapshot?.observedAt ?? null } }).catch(() => undefined)
    return snapshot
  },

  respond(id: string | number, result: JsonObject, request: { threadId: string; turnId?: string; method: string }): Promise<void> {
    return invoke<void>('app_server_respond', { id, result, ...request, turnId: request.turnId ?? null })
  },

  takeOverCodexThread(threadId: string, expectedTurnId: string): Promise<CodexResumeThreadResponse> {
    return invoke<CodexResumeThreadResponse>('app_server_take_over', { threadId, expectedTurnId })
  },

  getRuntimeVersions(): Promise<RuntimeVersions> {
    return invoke<RuntimeVersions>('runtime_versions')
  },

  codexUpdateStatus(force = false): Promise<CodexUpdateStatus> {
    return invoke<CodexUpdateStatus>('codex_update_status', { force })
  },

  installCodexUpdate(): Promise<CodexUpdateStatus> {
    return invoke<CodexUpdateStatus>('install_codex_update')
  },

  listenCodexUpdateProgress(handler: (stage: CodexUpdateStage) => void): Promise<() => void> {
    return listen<CodexUpdateStage>('codex-update:progress', (event) => handler(event.payload))
  },

  skipCodexUpdate(version: string): Promise<CodexUpdateStatus> {
    return invoke<CodexUpdateStatus>('skip_codex_update', { version })
  },

  recordClientDiagnostic(diagnostic: ClientDiagnostic): Promise<void> {
    return invoke<void>('record_client_diagnostic', { diagnostic })
  },

  openDiagnosticsDirectory(): Promise<void> {
    return invoke<void>('open_diagnostics_directory')
  },

  setWindowTheme(theme: 'light' | 'dark'): Promise<void> {
    return getCurrentWindow().setTheme(theme)
  },

  async openExternalUrl(url: string): Promise<void> {
    return openUrl(nativeSeaTalkUrl(url))
  },

  openSessionLink(url: string): Promise<void> {
    return invoke('open_session_link', { url })
  },

  listWorkspaces(): Promise<Workspace[]> {
    return invoke<Workspace[]>('list_workspaces')
  },

  workspaceUsage(): Promise<WorkspaceUsage[]> {
    return invoke<WorkspaceUsage[]>('workspace_usage')
  },

  async chooseWorkspace(): Promise<Workspace | null> {
    const path = await open({
      directory: true,
      multiple: false,
      title: '选择 Git 主工作区',
    })
    if (!path || Array.isArray(path)) return null
    return invoke<Workspace>('register_workspace', { path })
  },

  async readMarkdownImage(path: string, cwd?: string): Promise<ArrayBuffer> {
    const bytes = await invoke<ArrayBuffer | number[]>('read_markdown_image', { path, cwd: cwd ?? null })
    return bytes instanceof ArrayBuffer ? bytes : new Uint8Array(bytes).buffer
  },

  desktopPetCatalog: () => invoke<DesktopPetCatalog>('desktop_pet_catalog'),
  desktopPetDownloadHd: () => invoke<void>('desktop_pet_download_hd'),
  desktopPetSetScale: (percent: number) => invoke<void>('desktop_pet_set_scale', { percent }),
  async desktopPetMovie(status: DesktopPetStatus, animation: number | null): Promise<ArrayBuffer> {
    const bytes = await invoke<ArrayBuffer | number[]>('desktop_pet_movie', { status, animation })
    return bytes instanceof ArrayBuffer ? bytes : new Uint8Array(bytes).buffer
  },
  desktopPetSelect: (key: PetKey) => invoke<void>('desktop_pet_select', { key }),
  desktopPetSnapshot: () => invoke<DesktopPetSnapshot>('desktop_pet_snapshot'),
  desktopPetPublish: (activity: DesktopPetActivity) => invoke<void>('desktop_pet_publish', { activity }),
  desktopPetVisibility: (visible?: boolean) => invoke<boolean>('desktop_pet_visibility', { visible: visible ?? null }),
  desktopPetOpen: () => invoke<void>('desktop_pet_open'),
  desktopPetMenu: () => invoke<void>('desktop_pet_menu'),
  desktopPetDrag: () => invoke<void>('desktop_pet_drag'),
  desktopPetSetHitBounds: (bounds: DesktopPetHitBounds | null) => invoke<void>('desktop_pet_set_hit_bounds', { bounds }),
  desktopPetSetLayout: (layout: DesktopPetLayout) => invoke<void>('desktop_pet_set_layout', { layout }),
  desktopAssistantHide: () => invoke<void>('desktop_assistant_hide'),
  desktopAssistantRequest: <Action extends keyof DesktopAssistantOperations>(action: Action, args: DesktopAssistantOperations[Action]['args']) =>
    invoke<DesktopAssistantOperations[Action]['result']>('desktop_assistant_request', { action, args }),
  desktopAssistantReply: (id: string, result: unknown, error?: string) =>
    invoke<void>('desktop_assistant_reply', { id, result: result ?? null, error: error ?? null }),
  desktopAssistantState: (snapshot: DesktopAssistantSnapshot) => invoke<void>('desktop_assistant_state', { snapshot }),
  listenDesktopAssistantRequest: (handler: (request: DesktopAssistantRequest) => void) => listen<DesktopAssistantRequest>('desktop-assistant:request', event => handler(event.payload)),
  listenDesktopAssistantState: (handler: (snapshot: DesktopAssistantSnapshot) => void) => listen<DesktopAssistantSnapshot>('desktop-assistant:state', event => handler(event.payload)),
  async desktopPetImport(format: 'folder' | 'frames'): Promise<PetKey | null> {
    if (format === 'folder') {
      const folder = await open({ directory: true, multiple: false, title: '选择 Codex 宠物目录' })
      return typeof folder === 'string' ? invoke<PetKey>('desktop_pet_import', { folder, frames: null }) : null
    }
    const paths = await open({ multiple: true, title: '选择透明 PNG 或 WebP', filters: [{ name: '宠物图片', extensions: ['png', 'webp'] }] })
    const frames = Array.isArray(paths) ? paths : paths ? [paths] : []
    return frames.length ? invoke<PetKey>('desktop_pet_import', { folder: null, frames }) : null
  },
  async desktopPetAsset(key: PetKey, animation?: number): Promise<ArrayBuffer> {
    const bytes = await invoke<ArrayBuffer | number[]>('desktop_pet_asset', animation === undefined ? { key } : { key, animation })
    return bytes instanceof ArrayBuffer ? bytes : new Uint8Array(bytes).buffer
  },
  listenDesktopPetChanges: (handler: () => void) => listen('desktop-pet:changed', handler),
  listenDesktopPetVisibility: (handler: (visible: boolean) => void) => listen<boolean>('desktop-pet:visibility', event => handler(event.payload)),
  listenDesktopPetOpen: (handler: (target: DesktopPetOpenTarget) => void) => listen<DesktopPetOpenTarget>('desktop-pet:open', event => handler(event.payload)),

  async chooseComposerFiles(): Promise<string[]> {
    const paths = await open({
      directory: false,
      multiple: true,
      title: '添加图片或文件',
    })
    if (!paths) return []
    return Array.isArray(paths) ? paths : [paths]
  },

  pasteComposerImage(): Promise<{ path: string; name: string; width: number; height: number }> {
    return invoke('paste_composer_image')
  },

  validateComposerImage(path: string): Promise<{ path: string; name: string; width: number; height: number }> {
    return invoke('validate_composer_image', { path })
  },

  async chooseApiWorkbenchImportFiles(): Promise<string[]> {
    const paths = await open({
      directory: false,
      multiple: true,
      title: '导入 Postman Collection、Environment 或 Globals',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (!paths) return []
    return Array.isArray(paths) ? paths : [paths]
  },

  apiWorkbenchLoad(): Promise<ApiWorkbenchState | null> {
    return invoke<ApiWorkbenchState | null>('api_workbench_load')
  },

  apiWorkbenchSave(value: ApiWorkbenchState): Promise<ApiWorkbenchState> {
    return invoke<ApiWorkbenchState>('api_workbench_save', { value })
  },

  apiWorkbenchSend(input: ApiSendInput): Promise<ApiSendResponse> {
    return invoke<ApiSendResponse>('api_workbench_send', { input })
  },

  apiWorkbenchReadImportFile(path: string): Promise<string> {
    return invoke<string>('api_workbench_read_import_file', { path })
  },

  terminalCreate(cwd: string, cols: number, rows: number): Promise<TerminalSessionInfo> {
    return invoke<TerminalSessionInfo>('terminal_create', { input: { cwd, cols, rows } })
  },

  terminalWrite(sessionId: string, data: string): Promise<void> {
    return invoke<void>('terminal_write', { sessionId, data })
  },

  terminalResize(sessionId: string, cols: number, rows: number): Promise<void> {
    return invoke<void>('terminal_resize', { sessionId, cols, rows })
  },

  terminalClose(sessionId: string): Promise<void> {
    return invoke<void>('terminal_close', { sessionId })
  },

  terminalOpenIterm(cwd: string): Promise<void> {
    return invoke<void>('terminal_open_iterm', { cwd })
  },

  openWorkspaceApp(appId: WorkspaceAppId, cwd: string): Promise<void> {
    return invoke<void>('open_workspace_app', { appId, cwd })
  },

  openWorkspacePath(appId: WorkspaceAppId, cwd: string, path: string, line?: number): Promise<void> {
    return invoke<void>('open_workspace_path', { appId, cwd, path, line: line ?? null })
  },

  workspaceDeliveryContext(cwd: string): Promise<WorkspaceDeliveryContext> {
    return invoke<WorkspaceDeliveryContext>('workspace_delivery_context', { cwd })
  },

  gitChangedFiles(cwd: string): Promise<string> {
    return invoke<string>('git_changed_files', { cwd })
  },

  readHandoverTemplate(fileName: string, defaultContent: string): Promise<string> {
    return invoke<string>('read_handover_template', { fileName, defaultContent })
  },

  writeHandoverTemplate(fileName: string, content: string): Promise<void> {
    return invoke<void>('write_handover_template', { fileName, content })
  },

  writeHandoverDocument(fileName: string, content: string): Promise<void> {
    return invoke<void>('write_handover_document', { fileName, content })
  },

  readHandoverDocument(fileName: string): Promise<string> {
    return invoke<string>('read_handover_document', { fileName })
  },

  // 项目文档（活文档 / 共享白板）：seq 语义与落盘在 Rust `project_doc_store` 强制。

  projectDocMutateEntry(projectId: string, mutation: import('../../features/project-doc/types').EntryMutation): Promise<ProjectDocWriteOutcome> {
    return invoke('project_doc_mutate_entry', { projectId, mutation })
  },
  projectDocMeasure(projectId: string): Promise<import('../../features/project-doc/types').DocumentMeasure> {
    return invoke('project_doc_measure', { projectId })
  },
  projectDocBeginCompaction(projectId: string): Promise<import('../../features/project-doc/types').CompactionInput> {
    return invoke('project_doc_begin_compaction', { projectId })
  },
  projectDocCompleteCompaction(projectId: string, jobId: string, content: string): Promise<import('../../features/project-doc/types').CompactionResult> {
    return invoke('project_doc_complete_compaction', { projectId, jobId, content })
  },
  projectDocCancelCompaction(projectId: string, jobId: string): Promise<void> {
    return invoke('project_doc_cancel_compaction', { projectId, jobId })
  },
  projectDocReadVersion(projectId: string, seq: number): Promise<string> {
    return invoke('project_doc_read_version', { projectId, seq })
  },
  projectDocRestoreVersion(projectId: string, seq: number, baseSeq: number): Promise<ProjectDocWriteOutcome> {
    return invoke('project_doc_restore_version', { projectId, seq, baseSeq })
  },
  projectDocThreadBinding(threadId: string): Promise<ThreadProjectBinding | null> {
    return invoke<ThreadProjectBinding | null>('project_doc_thread_binding', { threadId })
  },

  projectDocBindThread(threadId: string, projectId: string): Promise<void> {
    return invoke<void>('project_doc_bind_thread', { threadId, projectId })
  },

  projectDocLockThreadBinding(threadId: string): Promise<void> {
    return invoke<void>('project_doc_lock_thread_binding', { threadId })
  },

  projectDocUnbindThread(threadId: string): Promise<void> {
    return invoke<void>('project_doc_unbind_thread', { threadId })
  },

  projectDocCreate(projectId: string, name: string): Promise<ProjectMeta> {
    return invoke<ProjectMeta>('project_doc_create', { projectId, name })
  },

  projectDocList(): Promise<ProjectMeta[]> {
    return invoke<ProjectMeta[]>('project_doc_list')
  },

  projectDocRename(projectId: string, name: string): Promise<void> {
    return invoke<void>('project_doc_rename', { projectId, name })
  },

  projectDocArchive(projectId: string): Promise<void> {
    return invoke<void>('project_doc_archive', { projectId })
  },

  projectDocSetShortName(projectId: string, shortName: string, onlyIfEmpty: boolean): Promise<string | null> {
    return invoke<string | null>('project_doc_set_short_name', { projectId, shortName, onlyIfEmpty })
  },

  projectDocGet(projectId: string): Promise<ProjectMeta> {
    return invoke<ProjectMeta>('project_doc_get', { projectId })
  },

  projectDocBindWorkspace(projectId: string, workspaceRoot: string): Promise<void> {
    return invoke<void>('project_doc_bind_workspace', { projectId, workspaceRoot })
  },

  projectDocWorkspaces(projectId: string): Promise<string[]> {
    return invoke<string[]>('project_doc_workspaces', { projectId })
  },

  projectDocRead(projectId: string): Promise<ProjectDocSnapshot> {
    return invoke<ProjectDocSnapshot>('project_doc_read', { projectId })
  },

  projectDocVersions(projectId: string): Promise<ProjectVersion[]> {
    return invoke<ProjectVersion[]>('project_doc_versions', { projectId })
  },

  projectDocWriteSection(input: {
    projectId: string
    section: SectionKey
    baseSeq?: number
    content: string
    updatedBy: string
    summary?: string
  }): Promise<ProjectDocWriteOutcome> {
    return invoke<ProjectDocWriteOutcome>('project_doc_write_section', {
      projectId: input.projectId,
      section: input.section,
      baseSeq: input.baseSeq ?? null,
      content: input.content,
      updatedBy: input.updatedBy,
      summary: input.summary ?? '',
    })
  },

  projectDocWriteDocument(input: {
    projectId: string
    baseSeq?: number
    content: string
    updatedBy: string
    summary?: string
  }): Promise<ProjectDocWriteOutcome> {
    return invoke<ProjectDocWriteOutcome>('project_doc_write_document', {
      projectId: input.projectId,
      baseSeq: input.baseSeq ?? null,
      content: input.content,
      updatedBy: input.updatedBy,
      summary: input.summary ?? '',
    })
  },

  projectDocListProposals(projectId: string): Promise<ProjectDocProposal[]> {
    return invoke<ProjectDocProposal[]>('project_doc_list_proposals', { projectId })
  },

  projectDocApproveProposal(proposalId: string): Promise<ProjectDocWriteOutcome> {
    return invoke<ProjectDocWriteOutcome>('project_doc_approve_proposal', { proposalId })
  },

  projectDocRejectProposal(proposalId: string): Promise<void> {
    return invoke<void>('project_doc_reject_proposal', { proposalId })
  },


  async listenTerminalEvents(handler: (event: TerminalEvent) => void): Promise<() => void> {
    return listen<TerminalEvent>('harness-terminal', (event) => handler(event.payload))
  },

  mapThreadWorkspaces(paths: string[]): Promise<Record<string, Workspace | null>> {
    return invoke<Record<string, Workspace | null>>('map_thread_workspaces', { paths })
  },

  listThreadStates(): Promise<ThreadUiState[]> {
    return invoke<ThreadUiState[]>('list_thread_states')
  },

  setThreadState(threadId: string, lastReadAt: number | null, badge: string | null): Promise<void> {
    return invoke<void>('set_thread_state', { threadId, lastReadAt, badge })
  },

  getAppState(key: string): Promise<string | null> {
    return invoke<string | null>('get_app_state', { key })
  },

  setAppState(key: string, value: string): Promise<void> {
    return invoke<void>('set_app_state', { key, value })
  },

  listComposerDrafts(): Promise<PersistedComposerDraftRecord[]> {
    return invoke<PersistedComposerDraftRecord[]>('list_composer_drafts')
  },

  upsertComposerDraft(conversationId: string, draft: unknown): Promise<void> {
    return invoke<void>('upsert_composer_draft', { input: { conversationId, draft } })
  },

  deleteComposerDraft(conversationId: string): Promise<void> {
    return invoke<void>('delete_composer_draft', { conversationId })
  },

  async listPluginInstances(): Promise<PluginInstanceRecord[]> {
    const instances = await invoke<PluginInstanceDto[]>('list_plugin_instances')
    return instances.map(pluginInstanceFromDto)
  },

  async upsertPluginInstance(instance: PluginInstanceRecord): Promise<PluginInstanceRecord> {
    const dto = await invoke<PluginInstanceDto>('upsert_plugin_instance', {
      input: {
        instanceId: instance.instanceId,
        pluginId: instance.pluginId,
        scopeKind: instance.scope.kind,
        scopeKey: pluginScopeKey(instance.scope),
        enabled: instance.enabled,
        config: instance.config,
      },
    })
    return pluginInstanceFromDto(dto)
  },

  deletePluginInstance(instanceId: string): Promise<void> {
    return invoke<void>('delete_plugin_instance', { instanceId })
  },

  getPluginState<T>(instanceId: string, key: string): Promise<T | null> {
    return invoke<T | null>('get_plugin_state', { instanceId, key })
  },

  setPluginState<T>(instanceId: string, key: string, value: T): Promise<void> {
    return invoke<void>('set_plugin_state', { instanceId, key, value })
  },

  readStudyProgress(cwd: string): Promise<string | null> {
    return invoke<string | null>('read_study_progress', { cwd })
  },

  listHarnessFiles(cwd: string, fallbackFilenames: string[], maxBytes: number, provider: 'codex' | 'claude' = 'codex'): Promise<HarnessFileTree> {
    return invoke<HarnessFileTree>('list_harness_files', { cwd, fallbackFilenames, maxBytes, provider })
  },

  readHarnessFile(cwd: string, path: string, fallbackFilenames: string[], provider: 'codex' | 'claude' = 'codex'): Promise<string> {
    return invoke<string>('read_harness_file', { cwd, path, fallbackFilenames, provider })
  },

  writeHarnessFile(cwd: string, path: string, content: string, fallbackFilenames: string[], provider: 'codex' | 'claude' = 'codex', expectedContent?: string): Promise<void> {
    return invoke<void>('write_harness_file', { cwd, path, content, fallbackFilenames, provider, expectedContent })
  },

  createHarnessDirectory(cwd: string, path: string, fallbackFilenames: string[], provider: 'codex' | 'claude' = 'codex'): Promise<void> {
    return invoke<void>('create_harness_directory', { cwd, path, fallbackFilenames, provider })
  },

  renameHarnessPath(cwd: string, path: string, nextPath: string, fallbackFilenames: string[], provider: 'codex' | 'claude' = 'codex'): Promise<void> {
    return invoke<void>('rename_harness_path', { cwd, path, nextPath, fallbackFilenames, provider })
  },

  removeHarnessPath(cwd: string, path: string, fallbackFilenames: string[], provider: 'codex' | 'claude' = 'codex'): Promise<void> {
    return invoke<void>('remove_harness_path', { cwd, path, fallbackFilenames, provider })
  },

  listPluginRuns(): Promise<AgentRun[]> {
    return invoke<AgentRun[]>('list_plugin_runs')
  },

  createAgentWorktree(cwd: string, runId: string): Promise<string> {
    return invoke<string>('create_agent_worktree', { cwd, runId })
  },

  removeAgentWorktree(cwd: string, runId: string): Promise<void> {
    return invoke<void>('remove_agent_worktree', { cwd, runId })
  },

  upsertPluginRun(run: AgentRun): Promise<AgentRun> {
    return invoke<AgentRun>('upsert_plugin_run', {
      input: {
        runId: run.runId,
        instanceId: run.instanceId,
        mode: run.mode,
        workspaceAccess: run.workspaceAccess,
        status: run.status,
        title: run.title,
        workspaceRoot: run.workspaceRoot,
        parentThreadId: run.parentThreadId,
        childThreadId: run.childThreadId,
        turnId: run.turnId,
        errorSummary: run.errorSummary,
        completedAt: run.completedAt,
        returnedAt: run.returnedAt,
        workspaceRemovedAt: run.workspaceRemovedAt,
      },
    })
  },

  drainQuestionLinks(): Promise<string[]> { return invoke('drain_question_links') },
  async listenQuestionLinks(handler: () => void): Promise<() => void> {
    return listen('questions:links-available', handler)
  },
  pendingUserInput(locator: QuestionLocator): Promise<ApprovalRequest | null> {
    if (locator.thread.startsWith('claude:')) return this.claudeRequest<ClaudePendingApproval | null>('question/pending',
      { sessionId: locator.thread, turnId: locator.turn, requestId: locator.request })
      .then(pending => pending ? approvalRequestFromSnapshot(pending) : null)
    return invoke('pending_user_input', { threadId: locator.thread, turnId: locator.turn, requestId: locator.request })
  },
  sendQuestionNotification(baseUrl: string, account: string, targetId: string, input: QuestionNotification): Promise<void> {
    return invoke('send_question_notification', { baseUrl, account, targetId, input })
  },

  seatalkTitleContext(reference: string): Promise<string> {
    return invoke<string>('seatalk_title_context', { reference })
  },
  seatalkRemoteCall<T>(action: 'status' | 'bindings' | 'messages' | 'send' | 'claim' | 'finish', input: Record<string, unknown> = {}): Promise<T> {
    return invoke<T>('seatalk_remote_call', { action, input })
  },

  localConnectorHealth(baseUrl: string): Promise<LocalConnectorHealth> {
    return invoke<LocalConnectorHealth>('local_connector_health', { baseUrl })
  },

  localConnectorListMessages(baseUrl: string, limit = 50): Promise<LocalConnectorMessage[]> {
    return invoke<LocalConnectorMessage[]>('local_connector_list_messages', { baseUrl, limit })
  },

  localConnectorSendMessage(baseUrl: string, input: LocalConnectorSendInput): Promise<{ ok: boolean; messageId?: string }> {
    return invoke<{ ok: boolean; messageId?: string }>('local_connector_send_message', { baseUrl, input })
  },

  jevStatus(): Promise<JevStatus> {
    return invoke<JevStatus>('jev_status')
  },

  jevEvaluate(input: JevRequest): Promise<JevResponse> {
    return invoke<JevResponse>('jev_evaluate', { input })
  },

  codexRadarModelTable(force = false): Promise<RadarModelTable> {
    return invoke<RadarModelTable>('codex_radar_model_table', { force })
  },

  usageCachedSnapshot(since: string, until: string): Promise<UsageSnapshot | null> {
    return invoke<UsageSnapshot | null>('usage_cached_snapshot', { since, until })
  },

  usageRefreshSnapshot(since: string, until: string): Promise<UsageSnapshot> {
    return invoke<UsageSnapshot>('usage_refresh_snapshot', { since, until })
  },

  codexAnalyticsCosts(query: CodexAnalyticsQuery): Promise<AnalyticsCosts> {
    return invoke<AnalyticsCosts>('codex_analytics_costs', { query })
  },
  codexAnalyticsRefreshMetadata(): Promise<number> {
    return invoke<number>('codex_analytics_refresh_metadata')
  },
  codexAnalyticsThreadUsage(threadId: string): Promise<AnalyticsThreadUsage | null> {
    return invoke<AnalyticsThreadUsage | null>('codex_analytics_thread_usage', { threadId })
  },
  codexAnalyticsSnapshot(query: CodexAnalyticsQuery): Promise<CodexAnalyticsSnapshot> {
    return invoke<CodexAnalyticsSnapshot>('codex_analytics_snapshot', { query })
  },

  codexAnalyticsConfigure(mode: CodexAnalyticsCounterMode): Promise<CodexAnalyticsCounterStatus> {
    return invoke<CodexAnalyticsCounterStatus>('codex_analytics_configure', { mode })
  },

  runQuickCommand(commandId: QuickCommandId): Promise<QuickCommandResult> {
    return invoke<QuickCommandResult>('run_quick_command', { commandId })
  },

  releaseCommandInfo(workspaceRoot: string, refresh = false): Promise<ReleaseCommandInfo> {
    return invoke<ReleaseCommandInfo>('release_command_info', { workspaceRoot, refresh })
  },

  releaseCommandStatus(workspaceRoot: string): Promise<ReleaseRunStatus | null> {
    return invoke<ReleaseRunStatus | null>('release_command_status', { workspaceRoot })
  },

  startReleaseCommand(workspaceRoot: string, version: string, baseSha: string): Promise<ReleaseRunStatus> {
    return invoke<ReleaseRunStatus>('start_release_command', { workspaceRoot, version, baseSha })
  },

  dismissReleaseFailure(workspaceRoot: string): Promise<ReleaseRunStatus | null> {
    return invoke<ReleaseRunStatus | null>('dismiss_release_failure', { workspaceRoot })
  },

  openReleaseLog(workspaceRoot: string, runId?: string): Promise<void> {
    return invoke<void>('open_release_log', { workspaceRoot, runId })
  },

  requestSystemNotificationPermission(): Promise<boolean> {
    return invoke<boolean>('request_system_notification_permission')
  },

  sendSystemNotification(input: SystemNotificationInput): Promise<void> {
    return invoke<void>('send_system_notification', { input })
  },

  dismissThreadSystemNotifications(threadId: string): Promise<void> {
    return invoke<void>('dismiss_thread_system_notifications', { threadId })
  },

  async listenSystemNotificationClicks(handler: (event: SystemNotificationClick) => void): Promise<() => void> {
    return listen<SystemNotificationClick>('system-notification:clicked', (event) => handler(event.payload))
  },

  async startCodexThread(workspaceRoot: string): Promise<string> {
    const response = await runtime.request<{ thread: Thread }>('thread/start', { cwd: workspaceRoot })
    return response.thread.id
  },

  async startCodexTurn(threadId: string, prompt: string): Promise<string> {
    const response = await invoke<{ turn: Turn }>('app_server_request', {
      method: 'turn/start',
      params: {
        threadId,
        clientUserMessageId: crypto.randomUUID(),
        input: [textInput(prompt)],
      },
    })
    return response.turn.id
  },

  interruptCodexTurn(threadId: string, turnId: string): Promise<void> {
    return invoke<void>('app_server_request', {
      method: 'turn/interrupt',
      params: { threadId, turnId },
    })
  },

  async inspectCodexThread(threadId: string): Promise<ThreadInspection> {
    const response = await resumeThread(threadId, 1)
    const turns = response.initialTurnsPage?.data ?? response.thread.turns ?? []
    return {
      active: response.thread.status.type === 'active',
      lastTurnStatus: turns[0]?.status ?? null,
    }
  },

  async readLastAgentMessage(threadId: string): Promise<string> {
    const response = await resumeThread(threadId, 5)
    const turns = response.initialTurnsPage?.data ?? response.thread.turns ?? []
    for (const turn of turns) {
      for (const item of [...turn.items].reverse()) {
        if (item.type === 'agentMessage' && item.text?.trim()) return item.text.trim()
      }
    }
    throw new Error('子 Agent 尚未生成可回传的结果')
  },

  listenEvents(handler: (event: AppServerEvent) => void): Promise<() => void> {
    return listen<AppServerEvent>('app-server:event', (event) => handler(event.payload))
  },

  listenTransport(handler: (event: JsonObject) => void): Promise<() => void> {
    return listen<JsonObject>('app-server:transport', (event) => handler(event.payload))
  },
}

export function recordWorkspaceContextDiagnostic(diagnostic: Omit<ClientDiagnostic, 'area'>): void {
  void runtime.recordClientDiagnostic({ area: 'workspace-context', ...diagnostic }).catch(() => undefined)
}

interface ResumeThreadResponse {
  thread: Thread
  initialTurnsPage?: { data: Turn[]; nextCursor: string | null } | null
}

function resumeThread(threadId: string, limit: number): Promise<ResumeThreadResponse> {
  return runtime.request<ResumeThreadResponse>('thread/resume', {
    threadId, excludeTurns: true, initialTurnsPage: { limit, sortDirection: 'desc', itemsView: 'summary' },
  })
}

function pluginScopeKey(scope: PluginScope): string | null {
  if (scope.kind === 'workspace') return scope.workspaceRoot
  if (scope.kind === 'thread') return scope.threadId
  return null
}

function pluginInstanceFromDto(dto: PluginInstanceDto): PluginInstanceRecord {
  let scope: PluginScope
  if (dto.scopeKind === 'workspace' && dto.scopeKey) scope = { kind: 'workspace', workspaceRoot: dto.scopeKey }
  else if (dto.scopeKind === 'thread' && dto.scopeKey) scope = { kind: 'thread', threadId: dto.scopeKey }
  else scope = { kind: 'global' }
  return {
    instanceId: dto.instanceId,
    pluginId: dto.pluginId,
    scope,
    enabled: dto.enabled,
    config: dto.config,
    createdAt: dto.createdAt,
    updatedAt: dto.updatedAt,
  }
}
