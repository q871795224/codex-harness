import net from 'node:net'
import { constants as fsConstants } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createInterface } from 'node:readline'
import { chmod, mkdir, open, readFile, readdir, realpath, rm, opendir, stat } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join, isAbsolute, relative, basename } from 'node:path'
import process from 'node:process'
import { z } from 'zod'

const GATEWAY_ENVIRONMENT_KEYS = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY']
const ALLOWED_ENVIRONMENT = new Set([
  'HOME',
  'PATH',
  'TMPDIR',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'CLAUDE_CONFIG_DIR',
  ...GATEWAY_ENVIRONMENT_KEYS,
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'CODEX_HARNESS_CLAUDE_PATH',
  'CODEX_HARNESS_CLAUDE_SOCKET',
])
for (const key of Object.keys(process.env)) {
  if (!ALLOWED_ENVIRONMENT.has(key)) delete process.env[key]
}

// The SDK adds its own variables to process.env when creating a query. Keep
// those mutations out of both the launch allowlist and reuse comparisons.
const inheritedEnvironment = { ...process.env }

async function queryEnvironment(relay = false) {
  const configured = Object.create(null)
  if (process.env.HOME) {
    let content
    try {
      content = await readFile(join(process.env.HOME, '.codex-harness', 'secrets'), 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') throw new Error('无法读取 ~/.codex-harness/secrets')
    }
    // Match the Codex loader's plain KEY=value format; do not execute shell code.
    for (const rawLine of (content ?? '').split('\n')) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#')) continue
      const separator = line.indexOf('=')
      if (separator < 1) continue
      const key = line.slice(0, separator).trim()
      if (key) configured[key] = line.slice(separator + 1).trim()
    }
  }
  // Keep explicit values local to this query so edits and removals take effect next time.
  const env = { ...configured, ...inheritedEnvironment, CLAUDE_AGENT_SDK_CLIENT_APP: 'codex-harness' }
  // Keep relay tools isolated while using the same gateway as Claude Code.
  // An explicit gateway configuration takes precedence as a unit to keep credentials with their endpoint.
  if (relay && !GATEWAY_ENVIRONMENT_KEYS.some(key => Object.hasOwn(env, key))) {
    const configDir = env.CLAUDE_CONFIG_DIR || (env.HOME && join(env.HOME, '.claude'))
    if (configDir) {
      let settings
      try {
        settings = JSON.parse(await readFile(join(configDir, 'settings.json'), 'utf8'))
      } catch (error) {
        if (error?.code !== 'ENOENT') throw new Error('无法读取 Claude 用户设置中的网关配置')
      }
      for (const key of GATEWAY_ENVIRONMENT_KEYS) {
        const value = settings?.env?.[key]
        if (typeof value === 'string') env[key] = value
      }
    }
  }
  return env
}

// Older user-installed CLIs predate prompt snapshots and reject the flag.
async function relayPromptArgs(env) {
  if (!claudePath) return {}
  const { stdout } = await promisify(execFile)(claudePath, ['--help'], { env, timeout: 5_000 })
  return stdout.includes('--system-prompt-snapshot') ? { 'system-prompt-snapshot': 'off' } : {}
}

let sdk
try {
  sdk = await import('@anthropic-ai/claude-agent-sdk')
} catch {
  sdk = await import('./sdk.mjs')
}
const { getSessionMessages, getSubagentMessages, listSessions, listSubagents, forkSession, query, createSdkMcpServer } = sdk

const PROTOCOL_VERSION = 5
const MAX_REPLAY_EVENTS = 5_000
const DEFAULT_MAX_TURNS = 65_536
const socketPath = process.env.CODEX_HARNESS_CLAUDE_SOCKET
const lockPath = `${socketPath}.lock`
const claudePath = process.env.CODEX_HARNESS_CLAUDE_PATH || undefined
const daemonInstanceId = randomUUID()
const activeTurns = new Map()
const sessionQueries = new Map()
const relayActivityCache = new Map()
const QUERY_IDLE_MS = 5 * 60_000
const LEGACY_RESULT_GRACE_MS = 1_000
const INTERRUPT_GRACE_MS = 1_000
const pendingApprovals = new Map()
const pendingHarnessCalls = new Map()
const sessionStates = new Map()
const modelCache = new Map()
const clients = new Set()
const replayEvents = []
let nextSequence = 1
let stopping = false
let restartWhenIdle = false
let restartTimer
let lockHandle

// Identifies the code this process loaded. Harness compares it with the files
// it installed and asks an outdated daemon to restart once it is idle, so a
// release never kills a running turn. Format must match claude_runtime.rs.
async function fileDigest(url) {
  try {
    return createHash('sha256').update(await readFile(url)).digest('hex')
  } catch {
    return 'none'
  }
}
const runtimeId = `${await fileDigest(new URL(import.meta.url))}:${await fileDigest(new URL('./sdk.mjs', import.meta.url))}`

const FALLBACK_MODELS = [
  { value: 'sonnet', resolvedModel: null, displayName: 'Claude Sonnet', description: 'Balanced speed and quality.', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'], supportsAdaptiveThinking: true, supportsFastMode: false, supportsAutoMode: false },
  { value: 'opus', resolvedModel: null, displayName: 'Claude Opus', description: 'Highest capability for complex tasks.', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'max'], supportsAdaptiveThinking: true, supportsFastMode: false, supportsAutoMode: false },
  { value: 'haiku', resolvedModel: null, displayName: 'Claude Haiku', description: 'Fast and efficient for routine tasks.', supportsEffort: false, supportedEffortLevels: [], supportsAdaptiveThinking: false, supportsFastMode: false, supportsAutoMode: false },
]

if (!socketPath) throw new Error('CODEX_HARNESS_CLAUDE_SOCKET is required')

function send(client, message) {
  if (!client.destroyed) client.write(`${JSON.stringify(message)}\n`)
}

function respond(client, id, result) {
  send(client, { id, result })
}

function fail(client, id, error) {
  send(client, { id, error: { message: errorMessage(error) } })
}

function emit(method, params) {
  const message = { method, params, seq: nextSequence++ }
  replayEvents.push(message)
  if (replayEvents.length > MAX_REPLAY_EVENTS) replayEvents.shift()
  for (const client of clients) send(client, message)
  return message
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function approvalEventParams(approval) {
  return {
    requestId: approval.requestId,
    sessionId: approval.sessionId,
    turnId: approval.turnId,
    toolName: approval.toolName,
    input: approval.input,
    suggestions: approval.suggestions,
  }
}

function approvalSnapshot() {
  return [...pendingApprovals.values()].map(approvalEventParams)
}

function runtimeSnapshot() {
  const snapshotSeq = nextSequence - 1
  return {
    daemonPid: process.pid,
    daemonInstanceId,
    latestEventSeq: snapshotSeq,
    snapshotSeq,
    activeTurns: activeTurnSnapshot(),
    sessionActivities: [...sessionQueries.values()].map(sessionActivity),
    pendingApprovals: approvalSnapshot(),
  }
}

function sessionState(sessionId, cwd = null) {
  let state = sessionStates.get(sessionId)
  if (!state) {
    state = {
      sessionId,
      cwd,
      providerSessionId: null,
      model: null,
      permissionMode: 'default',
      effort: null,
      lastStatus: null,
      lastResult: '',
      totalCostUsd: null,
      totalUsage: emptyUsage(),
      lastUsage: null,
      modelContextWindow: null,
      agents: new Map(),
      agentMessages: new Map(),
    }
    sessionStates.set(sessionId, state)
  }
  if (cwd) state.cwd = cwd
  return state
}

function emptyUsage() {
  return {
    totalTokens: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  }
}

function number(value) {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0
}

function valueOf(source, ...keys) {
  for (const key of keys) {
    if (source && source[key] !== undefined) return source[key]
  }
  return 0
}

function usageBreakdown(usage) {
  const inputTokens = number(valueOf(usage, 'input_tokens', 'inputTokens'))
  const cachedInputTokens = number(valueOf(usage, 'cache_read_input_tokens', 'cacheReadInputTokens'))
  const cacheWriteInputTokens = number(valueOf(usage, 'cache_creation_input_tokens', 'cacheCreationInputTokens'))
  const outputTokens = number(valueOf(usage, 'output_tokens', 'outputTokens'))
  const reasoningOutputTokens = number(valueOf(usage, 'reasoning_output_tokens', 'reasoningOutputTokens'))
  const explicitTotal = valueOf(usage, 'total_tokens', 'totalTokens')
  const totalTokens = explicitTotal ? number(explicitTotal) : inputTokens + cachedInputTokens + cacheWriteInputTokens + outputTokens
  return { totalTokens, inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens, reasoningOutputTokens }
}

function addUsage(left, right) {
  return Object.fromEntries(Object.keys(left).map((key) => [key, number(left[key]) + number(right[key])]))
}

function normalizeTurnUsage(sdkUsage, modelUsage, state) {
  const last = usageBreakdown(sdkUsage)
  state.totalUsage = addUsage(state.totalUsage, last)
  const contextWindow = Object.values(modelUsage && typeof modelUsage === 'object' ? modelUsage : {})
    .map((entry) => number(entry?.contextWindow))
    .filter((value) => value > 0)
    .reduce((current, value) => Math.max(current, value), state.modelContextWindow ?? 0)
  state.modelContextWindow = contextWindow || state.modelContextWindow || null
  state.lastUsage = {
    total: state.totalUsage,
    last,
    modelContextWindow: state.modelContextWindow,
  }
  return state.lastUsage
}

function modelInfo(model) {
  if (!model || typeof model !== 'object' || typeof model.value !== 'string') return null
  return {
    value: model.value,
    resolvedModel: typeof model.resolvedModel === 'string' ? model.resolvedModel : null,
    displayName: typeof model.displayName === 'string' ? model.displayName : model.value,
    description: typeof model.description === 'string' ? model.description : '',
    supportsEffort: model.supportsEffort === true,
    supportedEffortLevels: Array.isArray(model.supportedEffortLevels) ? model.supportedEffortLevels.filter((entry) => typeof entry === 'string') : [],
    supportsAdaptiveThinking: model.supportsAdaptiveThinking === true,
    supportsFastMode: model.supportsFastMode === true,
    supportsAutoMode: model.supportsAutoMode === true,
  }
}

function imageMediaType(path) {
  const normalized = path.toLowerCase()
  if (normalized.endsWith('.png')) return 'image/png'
  if (normalized.endsWith('.jpg') || normalized.endsWith('.jpeg')) return 'image/jpeg'
  if (normalized.endsWith('.gif')) return 'image/gif'
  if (normalized.endsWith('.webp')) return 'image/webp'
  throw new Error(`不支持的 Claude 图片格式: ${path}`)
}

async function userMessage(input, uuid) {
  const content = []
  for (const item of input ?? []) {
    if (item?.type === 'text' && typeof item.text === 'string') {
      content.push({ type: 'text', text: item.text })
    } else if (item?.type === 'localImage' && typeof item.path === 'string') {
      content.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: imageMediaType(item.path),
          data: await readFile(item.path, 'base64'),
        },
      })
    } else if (item?.type === 'skill') {
      throw new Error('Claude 会话请重新选择 Claude 原生 Skill')
    } else if (item?.type === 'mention' && typeof item.path === 'string') {
      content.push({ type: 'text', text: `请读取这个本地文件：${item.path}` })
    }
  }
  if (content.length === 0) throw new Error('Claude turn 输入不能为空')
  return {
    type: 'user',
    uuid,
    message: { role: 'user', content: content.length === 1 && content[0].type === 'text' ? content[0].text : content },
    parent_tool_use_id: null,
  }
}

function approvalRequest(sessionId, turnId, toolName, input, context) {
  const requestId = randomUUID()
  let resolveApproval
  let rejectApproval
  let removeAbortListener = () => {}
  const pending = {
    requestId,
    sessionId,
    turnId,
    toolName,
    input,
    suggestions: context?.suggestions ?? [],
    resolve: (decision) => {
      removeAbortListener()
      resolveApproval(decision)
    },
    expire: (reason) => {
      if (!pendingApprovals.delete(requestId)) return false
      removeAbortListener()
      emit('approval/expired', { ...approvalEventParams(pending), reason })
      rejectApproval(new Error('Claude approval was cancelled'))
      return true
    },
  }
  const promise = new Promise((resolve, reject) => {
    resolveApproval = resolve
    rejectApproval = reject
    const abort = () => pending.expire('turn-interrupted')
    removeAbortListener = () => context?.signal?.removeEventListener('abort', abort)
    context?.signal?.addEventListener('abort', abort, { once: true })
  })
  pendingApprovals.set(requestId, pending)
  emit('approval/requested', approvalEventParams(pending))
  if (context?.signal?.aborted) pending.expire('turn-interrupted')
  return promise
}

function assistantBlocks(message, sessionId, turnId, dispatch) {
  if (message.parent_tool_use_id) return
  for (const block of message.message?.content ?? []) {
    if (block.type === 'text') {
      if (dispatch && block.text.trim() && block.text.trim() !== '已派发。') dispatch.substantive = true
      emit('message/completed', {
        sessionId,
        turnId,
        itemId: `${turnId}:assistant`,
        providerMessageId: message.uuid ?? null,
        text: block.text,
      })
    } else if (block.type === 'tool_use') {
      if (['mcp__harness__harness_session_spawn', 'mcp__harness__harness_session_send'].includes(block.name)) dispatch?.pending.add(block.id)
      emit('tool/started', {
        sessionId,
        turnId,
        itemId: block.id,
        toolName: block.name,
        input: block.input,
      })
    }
  }
}

function streamDelta(message, sessionId, turnId) {
  if (message.parent_tool_use_id) return
  const event = message.event
  if (event?.type !== 'content_block_delta' || event.delta?.type !== 'text_delta') return
  emit('message/delta', {
    sessionId,
    turnId,
    itemId: `${turnId}:assistant`,
    delta: event.delta.text,
  })
}

function userBlocks(message, sessionId, turnId, dispatch) {
  if (message.parent_tool_use_id) return
  const content = message.message?.content
  if (!Array.isArray(content)) return
  for (const block of content) {
    if (block?.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue
    const dispatched = dispatch?.pending.delete(block.tool_use_id)
    if (dispatched) {
      try {
        const receipt = JSON.parse(block.content?.[0]?.text)
        if (block.is_error || receipt.status !== 'running' || !receipt.threadId || !receipt.turnId || receipt.callbackWarning) dispatch.issue = true
        else dispatch.confirmed = true
      } catch { dispatch.issue = true }
    }
    emit('tool/completed', {
      sessionId,
      turnId,
      itemId: block.tool_use_id,
      isError: Boolean(block.is_error),
      result: message.tool_use_result,
      contentItems: block.content,
    })
  }
}

// Input stays open across turns so SDK control responses and background work
// retain their channel. A result is not EOF: SDK idle is the turn-over signal.
function inputQueue() {
  const messages = []
  let wake
  let ended = false
  return {
    push(message) { messages.push(message); wake?.(); wake = undefined },
    end() { ended = true; wake?.(); wake = undefined },
    async *[Symbol.asyncIterator]() {
      while (!ended) {
        if (messages.length) yield messages.shift()
        else await new Promise(resolve => { wake = resolve })
      }
    },
  }
}

function finishTurn(runtime, status, message) {
  const active = activeTurns.get(runtime.sessionId)
  if (!active || active.runtime !== runtime) return
  clearTimeout(active.resultTimer)
  clearTimeout(active.interruptTimer)
  const result = active.result
  const state = sessionState(runtime.sessionId)
  for (const pending of pendingApprovals.values()) {
    if (pending.sessionId === runtime.sessionId && pending.turnId === active.turnId) pending.expire('turn-ended')
  }
  for (const pending of pendingHarnessCalls.values()) {
    if (pending.waiting && pending.sessionId === runtime.sessionId && pending.turnId === active.turnId) {
      pending.finish(new Error('路由等待已结束'))
    }
  }
  // Release ownership BEFORE notifying the UI (which can immediately drain a queue).
  activeTurns.delete(runtime.sessionId)
  publishSessionActivity(runtime)
  state.lastStatus = status
  emit(`turn/${status}`, {
    sessionId: runtime.sessionId, turnId: active.turnId, updatedAt: Date.now(),
    providerSessionId: state.providerSessionId,
    ...(status === 'completed' ? {
      result: result?.result ?? '', usage: state.lastUsage,
      ...(active.dispatch?.confirmed && !active.dispatch.pending.size && !active.dispatch.issue
        && !active.dispatch.substantive && result?.result?.trim() === '已派发。' ? { relayDispatchOnly: true } : {}),
      totalCostUsd: state.totalCostUsd, model: state.model,
      queuedTurnCount: number(result?.queued_turn_count),
    } : { code: result?.subtype, message: message ?? (result?.errors?.join('\n') || result?.subtype || 'Claude turn 已中断') }),
  })
  scheduleQueryCleanup(runtime)
}

function userBackgroundTasks(runtime) {
  return [...(runtime?.backgroundTasks.values() ?? [])].filter(task => !task.ambient)
}

function sessionActivity(runtime) {
  return {
    sessionId: runtime.sessionId,
    state: !runtime.busy ? 'idle' : runtime.sessionState ?? 'running',
    backgroundTaskCount: userBackgroundTasks(runtime).length,
  }
}

function publishSessionActivity(runtime) {
  const activity = sessionActivity(runtime)
  const signature = JSON.stringify(activity)
  if (signature !== runtime.lastActivity) {
    runtime.lastActivity = signature
    emit('session/activity', activity)
  }
  if (runtime.stopping && !runtime.busy && userBackgroundTasks(runtime).length === 0
    && !activeTurns.has(runtime.sessionId)) {
    clearTimeout(runtime.stopTimer)
    runtime.stopping = false
  }
}

async function stopSession(sessionId) {
  const active = activeTurns.get(sessionId)
  if (active && !active.runtime) throw new Error('Claude turn 正在准备，请稍后重试停止。')
  const runtime = sessionQueries.get(sessionId)
  if (!runtime) {
    return
  }
  if (runtime.stopping) return
  if (!active && !runtime.busy && userBackgroundTasks(runtime).length === 0) return
  runtime.stopping = true
  if (active) active.interrupted = true
  // ACKs do not prove work has stopped. Keep reporting activity until the SDK
  // confirms idle + no user tasks, or this session's transport has closed.
  runtime.stopTimer = setTimeout(() => {
    void closeSessionQuery(runtime).catch(() => undefined)
  }, INTERRUPT_GRACE_MS)
  runtime.stopTimer.unref()
  try {
    const controls = userBackgroundTasks(runtime).map(task => runtime.query.stopTask(task.task_id))
    if (active || runtime.busy) controls.push(runtime.query.interrupt())
    await Promise.race([Promise.all(controls), runtime.done])
  } catch {
    // An older CLI or a failed task-control call can still be stopped by closing
    // just this query. The shared daemon and other sessions remain untouched.
    await closeSessionQuery(runtime)
  }
}

function scheduleQueryCleanup(runtime) {
  clearTimeout(runtime.idleTimer)
  if (activeTurns.has(runtime.sessionId) || runtime.busy || runtime.backgroundTasks.size > 0 || runtime.closing) return
  runtime.idleTimer = setTimeout(() => void closeSessionQuery(runtime), QUERY_IDLE_MS)
  runtime.idleTimer.unref()
}

async function closeSessionQuery(runtime) {
  runtime.closing = true
  clearTimeout(runtime.idleTimer)
  clearTimeout(runtime.stopTimer)
  runtime.input.end()
  runtime.query.close?.()
  runtime.abortController.abort()
  await runtime.done
}

async function consumeSessionQuery(runtime) {
  const { sessionId } = runtime
  const state = sessionState(sessionId)
  let failure
  try {
    for await (const message of runtime.query) {
      if (!message.parent_tool_use_id && message.session_id && message.session_id !== state.providerSessionId) {
        state.providerSessionId = message.session_id
        emit('session/started', { sessionId, providerSessionId: message.session_id })
      }
      if (typeof message.model === 'string' && message.model) state.model = message.model
      if (message.type === 'system' && message.subtype === 'background_tasks_changed') {
        runtime.backgroundTasks = new Map((message.tasks ?? []).map(task => [task.task_id, task]))
        publishSessionActivity(runtime)
        scheduleQueryCleanup(runtime)
      }
      if (message.type === 'system' && message.subtype === 'session_state_changed') {
        runtime.hasLifecycleEvents = true
        runtime.sessionState = message.state
        runtime.busy = message.state !== 'idle'
        publishSessionActivity(runtime)
        scheduleQueryCleanup(runtime)
      }
      const active = activeTurns.get(sessionId)
      const owned = active?.runtime === runtime ? active : null
      const turnId = owned?.turnId ?? runtime.lastTurnId
      trackNativeAgent(runtime, message, turnId)
      if (message.parent_tool_use_id) {
        if (['assistant', 'user'].includes(message.type)) {
          const key = message.parent_tool_use_id
          const messages = state.agentMessages.get(key) ?? new Map()
          messages.set(message.uuid || randomUUID(), message)
          while (messages.size > 256) messages.delete(messages.keys().next().value)
          state.agentMessages.set(key, messages)
        }
        continue
      }
      if (message.type === 'stream_event') streamDelta(message, sessionId, turnId)
      else if (message.type === 'assistant') assistantBlocks(message, sessionId, turnId, owned?.dispatch)
      else if (message.type === 'user') userBlocks(message, sessionId, turnId, owned?.dispatch)
      else if (message.type === 'result') {
        // A resumed SDK query restores the provider session's cumulative cost.
        // Late results may carry an older snapshot.
        if (Number.isFinite(message.total_cost_usd) && message.total_cost_usd >= 0) {
          state.totalCostUsd = Math.max(state.totalCostUsd ?? 0, message.total_cost_usd)
        }
        // A delayed background result for a previous input cannot finish a new send.
        if (message.user_message_uuid) {
          runtime.resultIds = true
          if (message.user_message_uuid !== owned?.providerMessageId) continue
        } else if (runtime.resultIds && !owned?.result) continue
        if (!owned) continue
        owned.result = message
        state.lastUsage = normalizeTurnUsage(message.usage, message.modelUsage, state)
        if (message.subtype === 'success') state.lastResult = message.result ?? ''
        if (runtime.busy === false) {
          finishTurn(runtime, owned.interrupted ? 'interrupted'
            : message.subtype === 'success' ? 'completed' : 'failed')
        } else if (!runtime.hasLifecycleEvents) {
          // Older CLIs can report a final result without lifecycle notifications.
          // Keep their query open for background work, but release the logical turn.
          clearTimeout(owned.resultTimer)
          owned.resultTimer = setTimeout(() => {
            if (activeTurns.get(sessionId) !== owned || runtime.hasLifecycleEvents) return
            runtime.busy = false
            finishTurn(runtime, owned.interrupted ? 'interrupted'
              : owned.result.subtype === 'success' ? 'completed' : 'failed')
          }, LEGACY_RESULT_GRACE_MS)
          owned.resultTimer.unref()
        }
      } else if (message.type === 'system' && message.subtype === 'session_state_changed' && message.state === 'idle') {
        if (owned && (owned.result || owned.interrupted)) finishTurn(runtime, owned.interrupted ? 'interrupted'
          : owned.result?.subtype === 'success' ? 'completed' : 'failed')
      }
    }
  } catch (error) {
    failure = errorMessage(error)
  } finally {
    runtime.closing = true
    clearTimeout(runtime.idleTimer)
    clearTimeout(runtime.stopTimer)
    runtime.input.end()
    // Query.return() awaits the SDK's transport cleanup. Do not resume the same
    // provider session in a replacement CLI while that cleanup is still pending.
    try { await runtime.query.return?.() } catch (error) { failure ??= errorMessage(error) }
    runtime.busy = false
    for (const [id, agent] of state.agents) {
      if (agent.status !== 'running') continue
      const next = { ...agent, status: 'unknown', background: false }
      state.agents.set(id, next)
      emit('agent/updated', { sessionId, agent: next })
    }
    runtime.backgroundTasks.clear()
    if (sessionQueries.get(sessionId) === runtime) sessionQueries.delete(sessionId)
    for (const pending of pendingApprovals.values()) {
      if (pending.sessionId === sessionId) pending.expire('query-ended')
    }
    publishSessionActivity(runtime)
    const active = activeTurns.get(sessionId)
    if (active?.runtime === runtime) {
      // Older CLIs can end the stream without emitting session_state_changed.
      finishTurn(runtime, active.interrupted ? 'interrupted'
        : !failure && active.result?.subtype === 'success' ? 'completed' : 'failed',
      failure ?? (active.result ? undefined : 'Claude 消息流在回合完成前结束'))
    }
  }
}

// This is a host RPC, not model-visible input. Only the client that started the
// turn receives it. Never broadcast/replay a write to another Harness instance.
function harnessToolCall(runtime, tool, args) {
  const active = activeTurns.get(runtime.sessionId)
  const client = runtime.projectClient
  const relay = runtime.relay
  if (!active || active.runtime !== runtime || runtime.closing || active.interrupted || !client || client.destroyed) {
    return Promise.reject(new Error(relay ? '路由工具的来源会话未在运行或 Harness 已断开。' : '项目工具的来源会话未在运行或 Harness 已断开，请重新读取项目文档后继续。'))
  }
  const id = `${relay ? 'relay' : 'project'}:${randomUUID()}`
  return new Promise((resolve, reject) => {
    const waiting = relay && tool === 'harness_session_wait'
    const timer = waiting ? null : setTimeout(() => {
      pendingHarnessCalls.delete(id)
      reject(new Error(relay ? '路由工具回包超时，结果未知；请用列表工具核对。' : '项目工具回包超时，结果未知；请先读取项目文档核对，不要重复写入。'))
    }, relay && tool === 'harness_session_spawn' && (!args.cwd || args.cwd === 'auto') ? 120_000 : 20_000)
    const finish = (error, value) => {
      clearTimeout(timer)
      pendingHarnessCalls.delete(id)
      if (error) reject(error)
      else resolve(value)
    }
    pendingHarnessCalls.set(id, { client, sessionId: runtime.sessionId, turnId: active.turnId, waiting, relay, finish })
    send(client, { id, method: relay ? 'relay/toolCall' : 'project/toolCall', params: {
      threadId: runtime.sessionId, turnId: active.turnId, callId: id, tool, arguments: args,
    } })
  })
}

function harnessServer(runtime, definitions) {
  return createSdkMcpServer({ name: 'harness', alwaysLoad: true,
    tools: definitions.map(definition => {
      const schema = z.fromJSONSchema(definition.inputSchema)
      return { name: definition.name, description: definition.description, inputSchema: schema,
        handler: async args => {
          try {
            const result = await harnessToolCall(runtime, definition.name, schema.parse(args))
            return { isError: !result.success, content: result.contentItems.map(item => ({ type: 'text', text: item.text })) }
          } catch (error) {
            return { isError: true, content: [{ type: 'text', text: errorMessage(error) }] }
          }
        },
      }
    }),
  })
}

async function startTurn(params, client) {
  const { sessionId, turnId } = params
  if (!sessionId || !turnId || !params.cwd) throw new Error('Claude turn 缺少 sessionId、turnId 或 cwd')
  if (activeTurns.has(sessionId)) throw new Error('该 Claude 会话已有运行中的 turn')
  const active = { turnId, dispatch: params.relayInstructions ? { pending: new Set(), confirmed: false, issue: false, substantive: false } : null, providerMessageId: randomUUID(), runtime: null, result: null, interrupted: false }
  activeTurns.set(sessionId, active)
  try {
    const message = await userMessage(params.input, active.providerMessageId)
    const permissionMode = params.permissionMode ?? 'default'
    const settings = { cwd: params.cwd, model: params.model ?? null, effort: params.effort ?? null,
      permissionMode, maxTurns: params.maxTurns ?? DEFAULT_MAX_TURNS,
      projectTools: params.projectTools ?? [], runtimePlugin: params.runtimePlugin ?? null, relayInstructions: params.relayInstructions ?? null }
    const relay = Boolean(settings.relayInstructions)
    const env = await queryEnvironment(relay)
    const key = createHash('sha256').update(JSON.stringify([settings,
      Object.keys(env).sort().map(key => [key, env[key]])])).digest('hex')
    let runtime = sessionQueries.get(sessionId)
    if (runtime?.stopping) throw new Error('Claude 会话正在停止，请稍后重试。')
    if (runtime && (runtime.key !== key || runtime.closing)) {
      if (runtime.busy || runtime.backgroundTasks.size > 0) throw new Error('Claude 后台任务仍在运行，请结束后台任务后再更改模型、权限或环境配置。')
      await closeSessionQuery(runtime)
      runtime = null
    }
    const state = sessionState(sessionId, params.cwd)
    state.providerSessionId = params.providerSessionId ?? state.providerSessionId
    state.model = params.model ?? state.model
    state.permissionMode = permissionMode
    state.effort = params.effort ?? state.effort
    if (!runtime) {
      const abortController = new AbortController()
      runtime = { sessionId, key, input: inputQueue(), abortController,
        relay, backgroundTasks: new Map(), closing: false, projectClient: client }
      runtime.query = query({ prompt: runtime.input, options: {
        cwd: params.cwd,
        ...(state.providerSessionId ? { resume: state.providerSessionId } : {}),
        ...(params.model ? { model: params.model } : {}),
        ...(params.effort ? { effort: params.effort } : {}),
        ...(claudePath ? { pathToClaudeCodeExecutable: claudePath } : {}),
        settingSources: runtime.relay ? [] : ['user', 'project', 'local'], permissionMode,
        ...(!runtime.relay && settings.runtimePlugin ? { plugins: [{ type: 'local', path: settings.runtimePlugin }] } : {}),
        ...(runtime.relay ? {
          tools: [],
          extraArgs: await relayPromptArgs(env),
          systemPrompt: settings.relayInstructions.replaceAll('harness_session_', 'mcp__harness__harness_session_'),
        } : {}),
        ...(settings.projectTools.length ? {
          mcpServers: { harness: harnessServer(runtime, settings.projectTools) },
          allowedTools: settings.projectTools.map(tool => `mcp__harness__${tool.name}`),
        } : {}),
        ...(permissionMode === 'bypassPermissions' ? { allowDangerouslySkipPermissions: true } : {}),
        // AskUserQuestion is an interaction callback even in bypass mode. Without
        // canUseTool the CLI removes it from the model's available tools.
        canUseTool: (toolName, input, context) => permissionMode === 'bypassPermissions' && toolName !== 'AskUserQuestion'
          ? Promise.resolve({ behavior: 'allow', updatedInput: input })
          : approvalRequest(sessionId, activeTurns.get(sessionId)?.turnId ?? runtime.lastTurnId, toolName, input, context),
        maxTurns: settings.maxTurns, includePartialMessages: true, forwardSubagentText: true, abortController,
        env: { ...env, CODEX_HARNESS_THREAD_ID: sessionId },
      } })
      sessionQueries.set(sessionId, runtime)
      active.runtime = runtime
      runtime.done = consumeSessionQuery(runtime)
    }
    const selected = [...new Map((params.input ?? []).filter(item => item.type === 'claudeSkill')
      .map(item => [item.name, item])).values()]
    if (selected.length) {
      if (runtime.relay) throw new Error('路由会话不支持 Skill 选择')
      const cwd = await realpath(params.cwd)
      for (const item of selected) {
        if (typeof item.cwd !== 'string' || await realpath(item.cwd) !== cwd) {
          throw new Error('Skill 工作区已变化，请在目标工作区重新选择 Skill')
        }
      }
      const available = new Set((await selectableSkills(runtime.query)).map(skill => skill.name))
      for (const item of selected) {
        if (!available.has(item.name)) throw new Error(`Claude Skill ${item.name} 已不可用，请重新选择`)
      }
    }
    state.lastStatus = 'inProgress'
    runtime.projectClient = client
    clearTimeout(runtime.idleTimer)
    runtime.lastTurnId = turnId
    runtime.busy = true
    runtime.sessionState = 'running'
    active.runtime = runtime
    publishSessionActivity(runtime)
    emit('turn/started', { sessionId, turnId, updatedAt: Date.now() })
    emit('message/user', { sessionId, turnId, itemId: `${turnId}:user`, providerMessageId: active.providerMessageId, content: params.input ?? [] })
    // Let Claude expand each native skill before the real user message. These
    // transcript appends consume no model turn and also support manual-only skills.
    for (const skill of selected) runtime.input.push({ type: 'user', uuid: `c1a0de00-5c11-4a00-${randomUUID().slice(19)}`,
      message: { role: 'user', content: `/${skill.name}` }, parent_tool_use_id: null, shouldQuery: false })
    runtime.input.push(message)
    return { turnId, providerMessageId: active.providerMessageId }
  } catch (error) {
    if (activeTurns.get(sessionId) === active) activeTurns.delete(sessionId)
    if (active.runtime) scheduleQueryCleanup(active.runtime)
    throw error
  }
}

async function* waitForInput() {
  await new Promise(() => {})
}

async function queryOptions(params, abortController) {
  const permissionMode = params.permissionMode ?? 'default'
  return {
    cwd: params.cwd,
    ...(params.providerSessionId ? { resume: params.providerSessionId } : {}),
    ...(params.model ? { model: params.model } : {}),
    ...(params.effort ? { effort: params.effort } : {}),
    ...(claudePath ? { pathToClaudeCodeExecutable: claudePath } : {}),
    settingSources: ['user', 'project', 'local'],
    ...(params.runtimePlugin ? { plugins: [{ type: 'local', path: params.runtimePlugin }] } : {}),
    permissionMode,
    ...(permissionMode === 'bypassPermissions' ? { allowDangerouslySkipPermissions: true } : {}),
    maxTurns: params.maxTurns ?? DEFAULT_MAX_TURNS,
    includePartialMessages: false,
    abortController,
    env: await queryEnvironment(),
  }
}

async function listModels(params) {
  const cwd = typeof params.cwd === 'string' && params.cwd ? params.cwd : process.cwd()
  const cached = modelCache.get(cwd)
  if (cached && cached.expiresAt > Date.now()) return { models: cached.models }
  const abortController = new AbortController()
  try {
    const modelQuery = query({ prompt: waitForInput(), options: await queryOptions({ cwd }, abortController) })
    const initialization = await modelQuery.initializationResult()
    const models = (initialization.models ?? []).map(modelInfo).filter(Boolean)
    const result = models.length > 0 ? models : FALLBACK_MODELS
    modelCache.set(cwd, { models: result, expiresAt: Date.now() + 5 * 60_000 })
    return { models: result }
  } catch (error) {
    return { models: FALLBACK_MODELS, warning: errorMessage(error) }
  } finally {
    abortController.abort()
  }
}

async function readContext(params) {
  const sessionId = params.sessionId
  const state = sessionState(sessionId, params.cwd)
  if (activeTurns.has(sessionId)) {
    if (state.lastUsage) return contextFromUsage(state.lastUsage, state.model)
    throw new Error('Claude 会话当前正在运行，请等待回合结束后读取上下文。')
  }
  if (!state.providerSessionId && !params.providerSessionId) {
    if (state.lastUsage) return contextFromUsage(state.lastUsage, state.model)
    return null
  }
  const owner = sessionQueries.get(sessionId)
  const abortController = new AbortController()
  try {
    const contextQuery = owner?.query ?? query({
      prompt: waitForInput(),
      options: await queryOptions({
        cwd: params.cwd ?? state.cwd,
        providerSessionId: params.providerSessionId ?? state.providerSessionId,
        model: state.model,
        permissionMode: state.permissionMode,
        effort: state.effort,
      }, abortController),
    })
    await contextQuery.initializationResult()
    const usage = await contextQuery.getContextUsage()
    return {
      totalTokens: number(usage.totalTokens),
      maxTokens: number(usage.maxTokens),
      rawMaxTokens: number(usage.rawMaxTokens),
      percentage: number(usage.percentage),
      model: typeof usage.model === 'string' ? usage.model : state.model,
    }
  } catch (error) {
    if (state.lastUsage) return contextFromUsage(state.lastUsage, state.model)
    throw error
  } finally {
    abortController.abort()
  }
}

// File names only: Git supplies ignore rules in repositories. A bounded walk
// supports ordinary folders without requiring Codex, ripgrep or a shell.
const fileIndexes = new Map()
const FILE_LIMIT = 30_000
const SKIP_DIRECTORIES = new Set(['.git', 'node_modules', 'target', 'dist', '.cache', '.venv', 'venv'])

async function fileIndex(cwd) {
  const cached = fileIndexes.get(cwd)
  if (cached && cached.expiresAt > Date.now()) return cached.promise
  const promise = (async () => {
    try {
      const { stdout } = await promisify(execFile)('git', ['-C', cwd, 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.'],
        { encoding: 'utf8', timeout: 5_000, maxBuffer: 8 * 1024 * 1024, env: { ...inheritedEnvironment, LC_ALL: 'C' } })
      return [...new Set(stdout.split('\0').filter(path => path && !isAbsolute(path) && !path.split('/').includes('..')))].slice(0, FILE_LIMIT)
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error.code === 128 && /not a git repository/.test(error.stderr ?? ''))) throw error
    }
    const files = []
    let entries = 0
    async function walk(dir, depth) {
      const handle = await opendir(dir)
      for await (const entry of handle) {
        if (++entries > FILE_LIMIT) break
        const path = join(dir, entry.name)
        if (entry.isDirectory() && depth < 16 && !SKIP_DIRECTORIES.has(entry.name)) await walk(path, depth + 1).catch(error => { if (error.code !== 'EACCES' && error.code !== 'ENOENT') throw error })
        else if (entry.isFile()) files.push(relative(cwd, path))
      }
    }
    await walk(cwd, 0)
    return files
  })()
  fileIndexes.set(cwd, { promise, expiresAt: Date.now() + 5_000 })
  while (fileIndexes.size > 16) fileIndexes.delete(fileIndexes.keys().next().value)
  try { return await promise }
  catch (error) { if (fileIndexes.get(cwd)?.promise === promise) fileIndexes.delete(cwd); throw error }
}

function fileScore(path, query) {
  if (!query) return path.length
  const candidate = path.toLocaleLowerCase()
  const name = basename(candidate)
  if (name === query) return -10_000
  if (name.startsWith(query)) return -5_000 + path.length
  const direct = candidate.indexOf(query)
  if (direct >= 0) return -1_000 + direct + path.length
  let cursor = 0, gaps = 0, previous = -1
  for (const char of query) {
    const at = candidate.indexOf(char, cursor)
    if (at < 0) return null
    gaps += at - previous - 1
    previous = at
    cursor = at + 1
  }
  return gaps + path.length
}

async function searchFiles(params) {
  if (typeof params.cwd !== 'string' || !isAbsolute(params.cwd)) throw new Error('文件搜索缺少绝对路径 cwd')
  if (typeof params.query !== 'string' || params.query.length > 512) throw new Error('无效的文件搜索词')
  const cwd = await realpath(params.cwd)
  if (!(await stat(cwd)).isDirectory()) throw new Error('文件搜索 cwd 必须是目录')
  const query = params.query.toLocaleLowerCase().replaceAll('\\', '/')
  const ranked = (await fileIndex(cwd)).map(path => ({ path, score: fileScore(path, query) }))
    .filter(item => item.score !== null).sort((a, b) => a.score - b.score || a.path.localeCompare(b.path))
  const files = []
  for (const { path } of ranked.slice(0, 256)) {
    // Git can list deleted tracked files and submodules. Never offer directories.
    if (await stat(join(cwd, path)).then(info => info.isFile(), () => false)) {
      files.push({ root: cwd, path, file_name: basename(path), match_type: 'file' })
      if (files.length === 8) break
    }
  }
  return { files }
}

async function listSkills(params) {
  if (typeof params.cwd !== 'string' || !params.cwd) throw new Error('读取 Claude Skills 缺少 cwd')
  const abortController = new AbortController()
  let skillsQuery
  try {
    skillsQuery = query({ prompt: waitForInput(), options: await queryOptions(params, abortController) })
    return { source: 'Claude Agent SDK native skills and prompt commands',
      coverage: 'user-invocable skills and prompt commands; excludes hidden skills and terminal commands', complete: false,
      data: await selectableSkills(skillsQuery) }
  } finally {
    skillsQuery?.close?.()
    abortController.abort()
  }
}

async function selectableSkills(task) {
  // reloadSkills is the native model-invocable inventory. Combine it with the
  // user command surface to retain manual-only skills, while dropping TUI actions.
  const native = new Set((await task.reloadSkills()).skills.map(skill => skill.name))
  const commands = await task.supportedCommands()
  return commands.filter(command => (!command.builtin || native.has(command.name))
    && /^[a-zA-Z0-9_][a-zA-Z0-9_.:-]*$/.test(command.name))
    .map(({ name, description, argumentHint }) => ({ name, description, argumentHint }))
}

// SDK projection drops tool_use_result and currently loses child chains whose
// parents include attachment/API diagnostic records. Read only this validated
// session's local transcript; main conversation branch selection stays with SDK.
async function scopedTranscript(providerSessionId, agentId) {
  if (!/^[a-zA-Z0-9-]+$/.test(providerSessionId ?? '')) return null
  if (agentId !== undefined && !/^[a-zA-Z0-9_-]+$/.test(agentId)) throw new Error('无效的子 Agent ID')
  const configDir = inheritedEnvironment.CLAUDE_CONFIG_DIR || (inheritedEnvironment.HOME && join(inheritedEnvironment.HOME, '.claude'))
  if (!configDir) return null
  const projects = join(configDir, 'projects')
  let dirs
  try { dirs = await readdir(projects, { withFileTypes: true }) }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue
    const root = await realpath(join(projects, dir.name))
    const file = agentId === undefined ? join(root, `${providerSessionId}.jsonl`)
      : join(root, providerSessionId, 'subagents', `agent-${agentId}.jsonl`)
    let resolved
    try { resolved = await realpath(file) }
    catch (error) { if (error.code === 'ENOENT') continue; throw error }
    if (!resolved.startsWith(root + '/')) throw new Error('Claude 历史文件超出项目目录')
    const handle = await open(resolved, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw new Error('Claude 历史文件过大，暂时无法读取')
      const lines = (await handle.readFile('utf8')).split('\n')
      const messages = []
      for (let index = 0; index < lines.length; index++) {
        if (!lines[index].trim()) continue
        let message
        try { message = JSON.parse(lines[index]) }
        catch { if (index === lines.length - 1) break; throw new Error('Claude 历史文件包含无法解析的记录') }
        if (['user', 'assistant'].includes(message.type) && message.uuid && message.message) messages.push(message)
      }
      return messages
    } finally { await handle.close() }
  }
  return null
}

async function sessionMessagesAt(providerSessionId, cwd) {
  const options = cwd ? { dir: cwd } : {}
  const messages = await getSessionMessages(providerSessionId, options)
  // A user may change the execution cwd after a conversation has started.
  // Native history stays under its original project; the UUID still identifies it.
  return messages.length || !cwd ? { messages, options } : { messages: await getSessionMessages(providerSessionId), options: {} }
}

async function readSessionActivity({ cwd, registered }) {
  if (typeof cwd !== 'string' || !cwd || !registered || typeof registered !== 'object') {
    throw new Error('Claude 活动查询需要工作区目录与已登记的会话')
  }
  const activity = Object.create(null)
  if (typeof listSessions !== 'function' || typeof getSessionMessages !== 'function') return activity
  for (const { sessionId, lastModified } of await listSessions({ dir: cwd, includeWorktrees: false })) {
    if (!Object.hasOwn(registered, sessionId) || lastModified <= registered[sessionId]) continue
    const cached = relayActivityCache.get(sessionId)
    if (cached?.lastModified === lastModified && cached.cwd === cwd) {
      activity[sessionId] = cached.timestamp
      continue
    }
    const messages = await getSessionMessages(sessionId, { dir: cwd })
    const latest = messages.findLast(message => !message.parent_tool_use_id
      && (message.type === 'user' || message.type === 'assistant') && Number.isFinite(Date.parse(message.timestamp)))
    const timestamp = latest ? Date.parse(latest.timestamp) : lastModified
    if (relayActivityCache.size >= MAX_REPLAY_EVENTS) relayActivityCache.clear()
    relayActivityCache.set(sessionId, { cwd, lastModified, timestamp })
    activity[sessionId] = timestamp
  }
  return activity
}

async function forkHistory(params) {
  if (typeof forkSession !== 'function') throw new Error('当前 Claude SDK 不支持会话分支')
  const runtime = sessionQueries.get(params.sessionId)
  if (activeTurns.has(params.sessionId) || runtime?.busy || userBackgroundTasks(runtime).length) throw new Error('请等待 Claude 会话及后台任务结束后再创建分支')
  if (!params.providerSessionId || !params.cwd || !params.upToMessageId) throw new Error('Claude 分支缺少来源或消息边界')
  const { messages, options } = await sessionMessagesAt(params.providerSessionId, params.cwd)
  if (!messages.some(message => message.uuid === params.upToMessageId && message.type === 'assistant' && !message.parent_tool_use_id)) {
    throw new Error('分支边界已不可用，请重新加载来源会话')
  }
  return forkSession(params.providerSessionId, { ...options, upToMessageId: params.upToMessageId })
}

async function readHistory(params) {
  const providerSessionId = typeof params.providerSessionId === 'string'
    ? params.providerSessionId.trim()
    : ''
  if (!providerSessionId) return { messages: [] }
  if (typeof getSessionMessages !== 'function') {
    throw new Error('当前 Claude Agent SDK 不支持读取历史会话')
  }

  const cwd = typeof params.cwd === 'string' && params.cwd ? params.cwd : undefined
  const { messages: sdkMessages } = await sessionMessagesAt(providerSessionId, cwd)
  const raw = await scopedTranscript(providerSessionId)
  const byId = new Map((raw ?? []).map(message => [message.uuid, message]))
  // Reserved UUID namespace marks only our native no-query skill appends. The
  // actual user message already contains the selected $names; keep one UI turn.
  const messages = sdkMessages.filter(message => !(message.type === 'user'
    && message.uuid?.startsWith('c1a0de00-5c11-4a00-'))).map(message => ({ ...message, tool_use_result: byId.get(message.uuid)?.toolUseResult ?? byId.get(message.uuid)?.tool_use_result ?? message.tool_use_result ?? message.toolUseResult }))
  return {
    messages: messages.map((message) => ({
      type: message.type,
      uuid: message.uuid,
      sessionId: typeof message.session_id === 'string' ? message.session_id : providerSessionId,
      message: message.message,
      parentToolUseId: message.parent_tool_use_id ?? null,
      toolUseResult: message.tool_use_result ?? message.toolUseResult,
      timestamp: typeof message.timestamp === 'string' ? message.timestamp : null,
    })),
  }
}

// Native agents belong to this query. Never turn a child stop into a parent interrupt.
function trackNativeAgent(runtime, message, turnId) {
  if (message.type !== 'system' || message.ambient || message.skip_transcript) return
  const agents = sessionState(runtime.sessionId).agents
  const old = agents.get(message.task_id)
  if (message.subtype === 'task_started' && (message.task_type === 'local_agent' || message.subagent_type)) {
    agents.set(message.task_id, { id: message.task_id, toolUseId: message.tool_use_id, turnId,
      title: message.description || message.subagent_type || '子 Agent', status: 'running', background: message.is_backgrounded === true })
  } else if (old && message.subtype === 'task_progress') {
    agents.set(old.id, { ...old, summary: message.summary || message.description,
      totalTokens: message.usage?.total_tokens, durationMs: message.usage?.duration_ms })
  } else if (old && message.subtype === 'task_notification') {
    agents.set(old.id, { ...old, status: message.status, summary: message.summary,
      totalTokens: message.usage?.total_tokens ?? old.totalTokens, durationMs: message.usage?.duration_ms ?? old.durationMs })
  } else if (old && message.subtype === 'task_updated') {
    const patch = message.patch ?? {}
    const status = patch.status === 'killed' ? 'stopped'
      : ['running', 'completed', 'failed'].includes(patch.status) ? patch.status : old.status
    agents.set(old.id, { ...old, status, title: patch.description ?? old.title, background: patch.is_backgrounded ?? old.background })
  } else return
  emit('agent/updated', { sessionId: runtime.sessionId, agent: agents.get(message.task_id) })
}

async function nativeAgents(params) {
  const state = sessionState(params.sessionId, params.cwd)
  const providerSessionId = state.providerSessionId || params.providerSessionId
  const agents = new Map(state.agents)
  if (providerSessionId && typeof listSubagents === 'function') {
    let ids = await listSubagents(providerSessionId, { dir: state.cwd })
    if (!ids.length) ids = await listSubagents(providerSessionId)
    await Promise.all(ids.filter(id => !agents.has(id)).map(async id => {
      const first = typeof getSubagentMessages === 'function'
        ? (await getSubagentMessages(providerSessionId, id, { limit: 1 }))[0] : null
      const agent = { id, toolUseId: first?.parent_tool_use_id ?? undefined,
        title: `Agent ${id.slice(0, 8)}`, status: 'unknown', background: false }
      // A task_started event may have arrived during the disk read.
      if (!state.agents.has(id)) state.agents.set(id, agent)
      agents.set(id, state.agents.get(id))
    }))
  }
  return { agents: [...agents.values()] }
}

async function nativeAgentHistory(params) {
  if (typeof getSubagentMessages !== 'function') throw new Error('当前 Claude SDK 不支持子 Agent 历史')
  const { agents } = await nativeAgents(params)
  if (!agents.some(agent => agent.id === params.agentId)) throw new Error('子 Agent 不属于此会话')
  const state = sessionState(params.sessionId, params.cwd)
  const providerSessionId = state.providerSessionId || params.providerSessionId
  const disk = await scopedTranscript(providerSessionId, params.agentId)
    ?? await getSubagentMessages(providerSessionId, params.agentId, { dir: state.cwd })
  const agent = agents.find(agent => agent.id === params.agentId)
  const merged = new Map(disk.map(message => [message.uuid, message]))
  for (const [id, message] of state.agentMessages.get(agent.toolUseId) ?? []) merged.set(id, message)
  const messages = [...merged.values()]
  return { messages: messages.map(message => ({ type: message.type, uuid: message.uuid,
    sessionId: message.session_id ?? message.sessionId ?? providerSessionId, message: message.message, parentToolUseId: null,
    toolUseResult: message.toolUseResult ?? message.tool_use_result, timestamp: typeof message.timestamp === 'string' ? message.timestamp : null })) }
}

async function stopNativeAgent(params) {
  const agent = sessionStates.get(params.sessionId)?.agents.get(params.agentId)
  const runtime = sessionQueries.get(params.sessionId)
  if (!agent || agent.status !== 'running' || !runtime || runtime.closing) throw new Error('子 Agent 已结束或当前运行连接不可用')
  if (typeof runtime.query.stopTask !== 'function') throw new Error('当前 Claude SDK 不支持单独停止子 Agent')
  // StopTask also supports foreground local_agent tasks. The notification confirms termination.
  await runtime.query.stopTask(agent.id)
}

function contextFromUsage(usage, model) {
  const totalTokens = number(usage.last?.totalTokens ?? usage.total?.totalTokens)
  const maxTokens = number(usage.modelContextWindow)
  return {
    totalTokens,
    maxTokens,
    rawMaxTokens: maxTokens,
    percentage: maxTokens > 0 ? totalTokens / maxTokens * 100 : 0,
    model: model ?? '',
  }
}

function sessionStatus(params) {
  const state = sessionState(params.sessionId, params.cwd)
  const active = activeTurns.get(params.sessionId)
  return {
    sessionId: params.sessionId,
    providerSessionId: state.providerSessionId,
    active: Boolean(active),
    busy: Boolean(sessionQueries.get(params.sessionId)?.busy),
    backgroundTaskCount: userBackgroundTasks(sessionQueries.get(params.sessionId)).length,
    turnId: active?.turnId ?? null,
    lastTurnStatus: state.lastStatus,
    lastResult: state.lastResult,
    usage: state.lastUsage,
    costUsd: state.totalCostUsd,
  }
}

function activeTurnSnapshot() {
  return [...activeTurns.entries()].map(([sessionId, active]) => ({ sessionId, turnId: active.turnId }))
}

async function handle(client, request) {
  const { id, method, params = {} } = request
  if (method === 'initialize') {
    const lastEventSeq = Number.isSafeInteger(params.lastEventSeq) ? params.lastEventSeq : 0
    respond(client, id, { protocolVersion: PROTOCOL_VERSION, daemonVersion: '0.4.0', relaySessions: true, relayWait: true, waitContinuations: true, composerSkills: true, runtimeId, ...runtimeSnapshot() })
    for (const event of replayEvents) {
      if (event.seq > lastEventSeq) send(client, { ...event, replayed: true })
    }
    return
  }
  if (method === 'runtime/status') {
    respond(client, id, runtimeSnapshot())
    return
  }
  if (method === 'provider/models') {
    respond(client, id, await listModels(params))
    return
  }
  if (method === 'provider/files') {
    respond(client, id, await searchFiles(params))
    return
  }
  if (method === 'provider/skills') {
    respond(client, id, await listSkills(params))
    return
  }
  if (method === 'session/fork') {
    respond(client, id, await forkHistory(params))
    return
  }
  if (method === 'session/history') {
    respond(client, id, await readHistory(params))
    return
  }
  if (method === 'sessions/activity') {
    respond(client, id, await readSessionActivity(params))
    return
  }
  if (method === 'session/agents') {
    respond(client, id, await nativeAgents(params))
    return
  }
  if (method === 'session/agentHistory') {
    respond(client, id, await nativeAgentHistory(params))
    return
  }
  if (method === 'session/stopAgent') {
    await stopNativeAgent(params)
    respond(client, id, {})
    return
  }
  if (method === 'session/context') {
    respond(client, id, await readContext(params))
    return
  }
  if (method === 'session/status') {
    respond(client, id, sessionStatus(params))
    return
  }
  if (method === 'session/readLastMessage') {
    const result = sessionStatus(params).lastResult
    if (!result) throw new Error('Claude 会话尚未生成可读取的结果')
    respond(client, id, { text: result })
    return
  }
  if (method === 'turn/start') {
    if (activeTurns.has(params.sessionId) || (params.waitContinuation === true && (sessionQueries.get(params.sessionId)?.busy || userBackgroundTasks(sessionQueries.get(params.sessionId)).length > 0))) {
      if (params.waitContinuation === true || (params.relayContinuation === true && params.relayInstructions)) {
        respond(client, id, { accepted: false, reason: 'busy' })
        return
      }
      throw new Error('该 Claude 会话已有运行中的 turn')
    }
    const started = await startTurn(params, client)
    respond(client, id, { accepted: true, ...started })
    return
  }
  if (method === 'turn/interrupt') {
    const active = activeTurns.get(params.sessionId)
    if (!active) throw new Error('Claude 会话当前没有运行中的 turn')
    if (!active.runtime) throw new Error('Claude turn 正在准备，请稍后重试停止。')
    active.interrupted = true
    // Control ACK is not a terminal event. If idle never follows (or the control
    // request hangs), close this session's query and let its consumer finish it.
    active.interruptTimer ??= setTimeout(() => {
      if (activeTurns.get(params.sessionId) !== active) return
      void closeSessionQuery(active.runtime).catch(() => undefined)
    }, INTERRUPT_GRACE_MS)
    active.interruptTimer.unref()
    try {
      await Promise.race([active.runtime.query.interrupt(), active.runtime.done])
    } catch (error) {
      // Closing the SDK rejects outstanding control requests before its consumer
      // has emitted the terminal event. That is expected during forced stop.
      if (active.runtime.closing) await active.runtime.done
      else {
        if (activeTurns.get(params.sessionId) === active) {
          clearTimeout(active.interruptTimer)
          active.interruptTimer = undefined
          active.interrupted = false
        }
        throw error
      }
    }
    respond(client, id, {})
    return
  }
  if (method === 'session/stop') {
    const turnId = activeTurns.get(params.sessionId)?.turnId
    await stopSession(params.sessionId)
    respond(client, id, { turnId })
    return
  }
  if (method === 'question/pending') {
    const pending = pendingApprovals.get(params.requestId)
    respond(client, id, pending && pending.toolName === 'AskUserQuestion'
      && pending.sessionId === params.sessionId && pending.turnId === params.turnId
      ? approvalEventParams(pending) : null)
    return
  }
  if (method === 'approval/respond') {
    const pending = pendingApprovals.get(params.requestId)
    if (!pending) throw new Error('Claude approval 已不存在')
    let updatedInput = params.updatedInput ?? params.input ?? {}
    if (pending.toolName === 'AskUserQuestion' && params.allow) {
      const answers = updatedInput.answers
      const questions = pending.input.questions
      if (!Array.isArray(questions) || !questions.length || !answers || typeof answers !== 'object' || Array.isArray(answers)
        || Object.keys(answers).length !== new Set(questions.map(question => question.question)).size
        || questions.some(question => typeof answers[question.question] !== 'string' || !answers[question.question].trim())) {
        throw new Error('请回答所有 Claude 问题')
      }
      updatedInput = { ...pending.input, answers }
    }
    pendingApprovals.delete(params.requestId)
    const outcome = params.allow ? 'allowed' : 'denied'
    pending.resolve(params.allow
      ? { behavior: 'allow', updatedInput }
      : { behavior: 'deny', message: params.message || (pending.toolName === 'AskUserQuestion' ? '用户跳过了这些问题，请根据已有信息继续。' : 'User declined in Codex Harness') })
    const resolution = emit('approval/resolved', { ...approvalEventParams(pending), outcome })
    respond(client, id, { resolvedSeq: resolution.seq })
    return
  }
  if (method === 'daemon/restartWhenIdle') {
    // launchd KeepAlive relaunches the process with the newly installed code.
    restartWhenIdle = true
    const restarting = daemonIsIdle()
    respond(client, id, { restarting })
    if (restarting) void stopDaemon()
    else restartTimer ??= setInterval(restartIfIdle, 1_000)
    return
  }
  if (method === 'shutdown') {
    respond(client, id, {})
    void stopDaemon()
    return
  }
  throw new Error(`未知 Claude Provider 方法: ${method}`)
}

function daemonIsIdle() {
  return activeTurns.size === 0 && pendingApprovals.size === 0
    && [...sessionQueries.values()].every(runtime => !runtime.busy && userBackgroundTasks(runtime).length === 0)
}

function restartIfIdle() {
  if (restartWhenIdle && !stopping && daemonIsIdle()) void stopDaemon()
}

async function socketIsReachable() {
  return new Promise((resolve) => {
    const probe = net.createConnection(socketPath)
    probe.once('connect', () => {
      probe.destroy()
      resolve(true)
    })
    probe.once('error', () => resolve(false))
  })
}

function processIsAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

async function acquireLock() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      lockHandle = await open(lockPath, 'wx', 0o600)
      await lockHandle.writeFile(String(process.pid))
      return
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      const owner = Number.parseInt(await readFile(lockPath, 'utf8').catch(() => ''), 10)
      if (processIsAlive(owner)) throw new Error(`Claude Provider daemon is already starting or running (pid ${owner})`)
      await rm(lockPath, { force: true })
    }
  }
  throw new Error('无法取得 Claude Provider daemon lock')
}

async function prepareSocket() {
  await mkdir(dirname(socketPath), { recursive: true, mode: 0o700 })
  if (await socketIsReachable()) throw new Error('Claude Provider daemon is already running')
  await acquireLock()
  if (await socketIsReachable()) throw new Error('Claude Provider daemon is already running')
  await rm(socketPath, { force: true })
}

const server = net.createServer((client) => {
  clients.add(client)
  client.on('close', () => {
    clients.delete(client)
    for (const pending of pendingHarnessCalls.values()) {
      if (pending.client === client) pending.finish(new Error(pending.relay
        ? 'Harness 已断开，路由工具调用结果未知；重新连接后请用列表工具核对。'
        : 'Harness 已断开，项目写入结果未知；重新连接后请先读取文档核对。'))
    }
  })
  const lines = createInterface({ input: client, crlfDelay: Infinity })
  lines.on('line', (line) => {
    if (!line.trim()) return
    let request
    try {
      request = JSON.parse(line)
    } catch (error) {
      send(client, { error: { message: `无效 JSON: ${errorMessage(error)}` } })
      return
    }
    if (typeof request.id === 'string' && !request.method) {
      const pending = pendingHarnessCalls.get(request.id)
      if (pending?.client === client) pending.finish(request.error ? new Error(errorMessage(request.error.message)) : null, request.result)
      return
    }
    void handle(client, request).catch((error) => fail(client, request.id, error))
  })
})

async function stopDaemon() {
  if (stopping) return
  stopping = true
  clearInterval(restartTimer)
  await Promise.allSettled([...sessionQueries.values()].map(closeSessionQuery))
  for (const client of clients) client.end()
  server.close()
}

await prepareSocket()
server.listen(socketPath, async () => {
  await chmod(socketPath, 0o600)
})

process.on('SIGINT', () => void stopDaemon())
process.on('SIGTERM', () => void stopDaemon())
server.on('close', () => {
  void (async () => {
    await rm(socketPath, { force: true }).catch(() => undefined)
    await lockHandle?.close().catch(() => undefined)
    await rm(lockPath, { force: true }).catch(() => undefined)
    process.exit(0)
  })()
})
