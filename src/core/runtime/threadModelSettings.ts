import type { JsonObject } from '../domain/codex'

const KEY_PREFIX = 'threadModelSettings.v1:'

export class ThreadModelSettingsSaveError extends Error {
  constructor(cause: unknown) {
    super(`会话操作已生效，但无法保存模型设置，下次恢复可能使用原设置：${String(cause)}`)
  }
}

interface ModelRuntime {
  request(method: string, params: JsonObject): Promise<unknown>
  read(key: string): Promise<string | null>
  write(key: string, value: string): Promise<void>
}

// Save accepted choices immediately, even when no turn is sent. The per-thread
// queue prevents a resume from overtaking a settings update and its persistence.
export function createThreadModelSettingsRequest(runtime: ModelRuntime) {
  const pending = new Map<string, Promise<unknown>>()
  async function run(method: string, params: JsonObject): Promise<unknown> {
    const threadId = typeof params.threadId === 'string' ? params.threadId : null
    const sameHistory = !params.history && !params.path
    let saved: JsonObject = {}
    if (threadId && method !== 'thread/delete' && sameHistory) {
      const raw = await runtime.read(KEY_PREFIX + threadId)
      if (raw) {
        try { saved = modelPatch(JSON.parse(raw)) } catch { /* Ignore malformed preferences. */ }
      }
    }
    const restore = sameHistory && (method === 'thread/resume' || method === 'thread/fork')
      && !params.experimentalPredictionMode
    const config = params.config as JsonObject | undefined
    const requestParams = restore ? {
      ...(saved.model ? { model: saved.model } : {}),
      ...(saved.serviceTier !== undefined ? { serviceTier: saved.serviceTier } : {}),
      ...params,
      ...(saved.effort && config?.model_reasoning_effort === undefined
        ? { config: { ...config, model_reasoning_effort: saved.effort } } : {}),
    } : params
    const result = await runtime.request(method, requestParams)
    const response = result as { thread?: { id: string; ephemeral?: boolean }; model?: string; reasoningEffort?: string | null; serviceTier?: string | null } | null
    let saveId = threadId
    let next: JsonObject | null = null
    if ((method === 'thread/start' || method === 'thread/fork') && params.ephemeral !== true && !response?.thread?.ephemeral) {
      saveId = response?.thread?.id ?? null
      next = modelPatch({ ...requestParams, ...response, effort: response?.reasoningEffort ?? (requestParams.config as JsonObject | undefined)?.model_reasoning_effort })
    } else if (threadId && method === 'thread/settings/update') {
      const patch = modelPatch(params)
      if (Object.keys(patch).length) next = { ...saved, ...patch }
    } else if (threadId && method === 'thread/resume' && sameHistory) {
      // Older sessions have no Harness preference: let the native server recover
      // their model, then retain that effective selection for future resumes.
      next = { ...modelPatch({ ...response, effort: response?.reasoningEffort }), ...saved, ...modelPatch({ ...params, effort: config?.model_reasoning_effort }) }
      if (JSON.stringify(next) === JSON.stringify(saved)) next = null
    } else if (method === 'thread/delete') next = {}
    if (saveId && next && (method === 'thread/delete' || Object.keys(next).length)) {
      try { await runtime.write(KEY_PREFIX + saveId, JSON.stringify(next)) }
      catch (error) { throw new ThreadModelSettingsSaveError(error) }
    }
    return result
  }
  return async function request<T>(method: string, params: JsonObject): Promise<T> {
    if (!['thread/start', 'thread/resume', 'thread/fork', 'thread/settings/update', 'thread/delete'].includes(method)) {
      return runtime.request(method, params) as Promise<T>
    }
    const threadId = typeof params.threadId === 'string' ? params.threadId : null
    if (!threadId) return run(method, params) as Promise<T>
    const operation = (pending.get(threadId) ?? Promise.resolve()).catch(() => undefined).then(() => run(method, params))
    pending.set(threadId, operation)
    try { return await operation as T }
    finally { if (pending.get(threadId) === operation) pending.delete(threadId) }
  }
}

function modelPatch(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const input = value as JsonObject
  return {
    ...(typeof input.model === 'string' && input.model ? { model: input.model } : {}),
    ...(typeof input.effort === 'string' && input.effort ? { effort: input.effort } : {}),
    ...(input.serviceTier === null || typeof input.serviceTier === 'string' ? { serviceTier: input.serviceTier } : {}),
  }
}
