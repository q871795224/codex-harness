import type { Thread, ThreadCreditUsage, ThreadCreditUsageStatus, ThreadItemEntry, ThreadTokenUsage, Turn, TurnPlanStep, Workspace } from '../../core/domain/codex'
import { formatDuration } from '../../core/domain/format'
import type { RelayChildCost } from './useRelayChildCost'

export type ConversationStatId =
  | 'activity'
  | 'tokenSummary'
  | 'latestTurnDuration'
  | 'toolDuration'
  | 'cacheHitRate'
  | 'inputOutputTokens'
  | 'contextUsage'
  | 'cachedInputTokens'
  | 'cacheWriteTokens'
  | 'reasoningOutputTokens'
  | 'totalTurnDuration'
  | 'projectName'
  | 'gitBranch'
  | 'runState'
  | 'taskProgress'
  | 'usedTokens'
  | 'usd'

export interface ConversationStatPreference {
  id: ConversationStatId
  visible: boolean
}

export interface ConversationStatsPreferences {
  items: ConversationStatPreference[]
}

export interface ConversationStatsData {
  turns: Turn[]
  items: ThreadItemEntry[]
  tokenUsage: ThreadTokenUsage | null
  costUsd?: number | null
  relayChildCost?: RelayChildCost | null
  creditUsage: ThreadCreditUsage | null
  costStatus?: ThreadCreditUsageStatus
  costUpdatedAt?: number | null
  thread: Thread | null
  workspace: Workspace | null
  taskPlan: TurnPlanStep[] | null
}

export interface ConversationStatDefinition {
  id: ConversationStatId
  name: string
  description: string
  defaultVisible: boolean
}

export interface ConversationStatSegment {
  id: ConversationStatId
  text: string
  title?: string
}

export const CONVERSATION_STAT_DEFINITIONS: ConversationStatDefinition[] = [
  { id: 'activity', name: '已加载活动', description: '当前已加载的会话轮数与工具步骤数', defaultVisible: true },
  { id: 'tokenSummary', name: 'Token 总览', description: '会话累计 token 与最近一轮 token', defaultVisible: true },
  { id: 'latestTurnDuration', name: '本轮耗时', description: '最近一轮从开始到完成的耗时', defaultVisible: true },
  { id: 'toolDuration', name: '工具耗时', description: '已加载工具调用的累计执行耗时', defaultVisible: true },
  { id: 'cacheHitRate', name: '缓存命中率', description: '缓存输入 token 占全部输入 token 的比例', defaultVisible: true },
  { id: 'inputOutputTokens', name: '输入 / 输出', description: '会话累计输入与输出 token', defaultVisible: true },
  { id: 'contextUsage', name: '上下文占用', description: '最近一轮 token 相对模型上下文窗口的占用', defaultVisible: false },
  { id: 'cachedInputTokens', name: '缓存输入', description: '会话累计命中的缓存输入 token', defaultVisible: false },
  { id: 'cacheWriteTokens', name: '缓存写入', description: '会话累计写入缓存的输入 token', defaultVisible: false },
  { id: 'reasoningOutputTokens', name: '推理输出', description: '会话累计用于推理的输出 token', defaultVisible: false },
  { id: 'totalTurnDuration', name: '累计回合耗时', description: '已加载且有耗时数据的回合总耗时', defaultVisible: false },
  { id: 'projectName', name: '项目名', description: '当前会话所属的 Harness Git workspace 名称', defaultVisible: false },
  { id: 'gitBranch', name: 'Git 分支', description: 'App Server 会话元数据中的当前 Git 分支', defaultVisible: false },
  { id: 'runState', name: '运行状态', description: 'App Server 会话状态，包括就绪、工作中、等待操作和错误', defaultVisible: false },
  { id: 'taskProgress', name: '任务进度', description: 'App Server 最近一次 turn/plan/updated 通知中的计划进度', defaultVisible: false },
  { id: 'usedTokens', name: '已用 Token', description: 'App Server 返回的会话累计 token 数', defaultVisible: false },
  { id: 'usd', name: '费用', description: '会话累计美元费用，优先使用原生美元费用', defaultVisible: true },
]

const definitionById = new Map(CONVERSATION_STAT_DEFINITIONS.map((definition) => [definition.id, definition]))
const toolItemTypes = new Set(['commandExecution', 'mcpToolCall', 'dynamicToolCall', 'fileChange'])

export function defaultConversationStatsPreferences(): ConversationStatsPreferences {
  return {
    items: CONVERSATION_STAT_DEFINITIONS.map(({ id, defaultVisible }) => ({ id, visible: defaultVisible })),
  }
}

export function normalizeConversationStatsPreferences(value: unknown): ConversationStatsPreferences {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { items?: unknown }).items)) {
    return defaultConversationStatsPreferences()
  }
  const saved = (value as { items: unknown[] }).items
  const hasLegacyCredits = saved.some((candidate) => candidate && typeof candidate === 'object' && (candidate as { id?: unknown }).id === 'credits')
  const seen = new Set<ConversationStatId>()
  const items: ConversationStatPreference[] = []
  for (const candidate of saved) {
    if (!candidate || typeof candidate !== 'object') continue
    const savedId = (candidate as { id?: unknown }).id
    const id = savedId === 'credits' ? 'usd' : savedId
    if (typeof id !== 'string' || !definitionById.has(id as ConversationStatId)) continue
    const visible = (candidate as { visible?: unknown }).visible === true
    if (seen.has(id as ConversationStatId)) {
      // Merge the two former cost toggles without hiding a previously visible cost.
      if (id === 'usd' && hasLegacyCredits && visible) items.find((item) => item.id === 'usd')!.visible = true
      continue
    }
    seen.add(id as ConversationStatId)
    items.push({ id: id as ConversationStatId, visible })
  }
  for (const definition of CONVERSATION_STAT_DEFINITIONS) {
    if (!seen.has(definition.id)) items.push({ id: definition.id, visible: definition.defaultVisible })
  }
  return { items }
}

export function conversationStatDefinition(id: ConversationStatId): ConversationStatDefinition {
  return definitionById.get(id)!
}

export function conversationStatSegments(preferences: ConversationStatsPreferences, data: ConversationStatsData): ConversationStatSegment[] {
  if (!hasConversationActivity(data)) return []
  const toolItems = data.items.filter((entry) => toolItemTypes.has(entry.item.type))
  const toolDuration = sumDurations(toolItems.map((entry) => entry.item.durationMs))
  const totalTurnDuration = sumDurations(data.turns.map((turn) => turn.durationMs))
  const latestTurn = data.turns.at(-1) ?? null
  const total = data.tokenUsage?.total ?? null
  const last = data.tokenUsage?.last ?? null
  const contextWindow = data.tokenUsage?.modelContextWindow ?? null
  const usdMicros = data.creditUsage?.nativeUsdMicros ?? data.creditUsage?.usdMicros
  const costUsd = data.costUsd ?? (usdMicros === null || usdMicros === undefined ? null : usdMicros / 1_000_000)

  return preferences.items.flatMap((preference): ConversationStatSegment[] => {
    if (!preference.visible) return []
    switch (preference.id) {
      case 'activity':
        return data.turns.length > 0 || toolItems.length > 0
          ? [{ id: preference.id, text: `已加载 ${data.turns.length} 轮 · ${toolItems.length} 步` }]
          : []
      case 'tokenSummary':
        return total && last && (total.totalTokens > 0 || last.totalTokens > 0)
          ? [{ id: preference.id, text: `Tokens ${formatTokens(total.totalTokens)} / ${formatTokens(last.totalTokens)}` }]
          : []
      case 'latestTurnDuration':
        return latestTurn?.durationMs !== null && latestTurn?.durationMs !== undefined
          ? [{ id: preference.id, text: `本轮 ${formatDuration(latestTurn.durationMs)}` }]
          : []
      case 'toolDuration':
        return toolDuration > 0 ? [{ id: preference.id, text: `工具调用 ${formatDuration(toolDuration)}` }] : []
      case 'cacheHitRate':
        return total && total.inputTokens > 0
          ? [{ id: preference.id, text: `缓存命中 ${Math.round(Math.min(1, total.cachedInputTokens / total.inputTokens) * 100)}%` }]
          : []
      case 'inputOutputTokens':
        return total && (total.inputTokens > 0 || total.outputTokens > 0)
          ? [{ id: preference.id, text: `输入 ${formatTokens(total.inputTokens)} tok · 输出 ${formatTokens(total.outputTokens)} tok` }]
          : []
      case 'contextUsage': {
        if (!last || !contextWindow) return []
        const percent = Math.round(Math.min(100, Math.max(0, last.totalTokens / contextWindow * 100)))
        return [{ id: preference.id, text: `上下文 ${formatTokens(last.totalTokens)} / ${formatTokens(contextWindow)} · ${percent}%` }]
      }
      case 'cachedInputTokens':
        return total && total.cachedInputTokens > 0 ? [{ id: preference.id, text: `缓存输入 ${formatTokens(total.cachedInputTokens)} tok` }] : []
      case 'cacheWriteTokens':
        return total && total.cacheWriteInputTokens > 0 ? [{ id: preference.id, text: `缓存写入 ${formatTokens(total.cacheWriteInputTokens)} tok` }] : []
      case 'reasoningOutputTokens':
        return total && total.reasoningOutputTokens > 0 ? [{ id: preference.id, text: `推理输出 ${formatTokens(total.reasoningOutputTokens)} tok` }] : []
      case 'totalTurnDuration':
        return totalTurnDuration > 0 ? [{ id: preference.id, text: `累计回合 ${formatDuration(totalTurnDuration)}` }] : []
      case 'projectName':
        return data.workspace?.name ? [{ id: preference.id, text: `项目 ${data.workspace.name}` }] : []
      case 'gitBranch': {
        const branch = data.thread?.gitInfo?.branch ?? data.workspace?.branch
        return branch ? [{ id: preference.id, text: `分支 ${branch}` }] : []
      }
      case 'runState':
        return data.thread ? [{ id: preference.id, text: `状态 ${runStateLabel(data.thread.status)}` }] : []
      case 'taskProgress': {
        const plan = data.taskPlan
        if (!plan?.length) return []
        const completed = plan.filter((step) => step.status === 'completed').length
        const current = plan.find((step) => step.status === 'inProgress')?.step
        return [{ id: preference.id, text: `任务 ${completed}/${plan.length}${current ? ` · ${current}` : ''}` }]
      }
      case 'usedTokens':
        return total && total.totalTokens > 0 ? [{ id: preference.id, text: `已用 ${formatTokens(total.totalTokens)} tok` }] : []
      case 'usd': {
        const children = data.relayChildCost
        if (children && (children.count > 0 || children.unavailable)) {
          const pending = children.unavailable || (children.stale ?? 0) > 0
          const total = !pending && children.priced === children.count && costUsd !== null ? costUsd + children.usd : null
          const parent = costUsd === null ? '待查询' : formatUsdDollars(costUsd)
          const child = children.priced > 0 ? formatUsdDollars(children.usd) : '待查询'
          const coverage = children.priced < children.count ? `（${children.priced}/${children.count} 个已查到）` : ''
          const verification = pending ? `（${children.unavailable ? '待更新' : `${children.stale} 个待核对`}）` : ''
          const split = `路由 ${parent} · 子会话 ${child}${coverage}${verification}`
          const stale = data.costStatus === 'error' ? '（待更新）' : ''
          const text = total === null ? `整组${pending ? '待核对' : '待齐'} · ${split}` : `整组 ${formatUsdDollars(total)}${stale} · ${split}`
          const estimate = data.thread?.id.startsWith('claude:') || children.estimated > 0
            || (data.creditUsage?.usdMicros != null && data.creditUsage.nativeUsdMicros == null)
          const source = pending ? '子会话费用缺失或回退，展示已记录金额，完整累计待核对'
            : estimate ? '累计美元费用，含模型用量估算' : '累计美元费用，使用 Codex 原生金额'
          const share = total !== null && total > 0 && costUsd !== null ? `。路由占 ${Math.round(costUsd / total * 100)}%` : ''
          return [{ id: preference.id, text, title: source + share }]
        }
        if (costUsd !== null) {
          const suffix = data.costStatus === 'error' ? '（待更新）' : data.costStatus === 'loading' ? '（更新中）' : ''
          const source = data.costUsd != null ? 'Claude SDK 估算' : data.creditUsage?.nativeUsdMicros != null ? '原生金额' : '服务端估算'
          const checked = data.costUpdatedAt ? `；上次查询 ${new Date(data.costUpdatedAt).toLocaleTimeString()}` : ''
          return [{ id: preference.id, text: `${formatUsdDollars(costUsd)}${suffix}`, title: `会话累计美元费用 · ${source}${checked}` }]
        }
        if (!data.costStatus) return []
        const text = data.costStatus === 'loading' ? '费用查询中…' : data.costStatus === 'error' ? '费用查询失败' : '费用暂不可用'
        return [{ id: preference.id, text, title: '暂未取得会话美元费用' }]
      }
    }
  })
}

function hasConversationActivity(data: ConversationStatsData): boolean {
  return data.turns.length > 0
    || data.items.length > 0
    || (data.tokenUsage?.total.totalTokens ?? 0) > 0
}

function runStateLabel(status: Thread['status']): string {
  if (status.type === 'systemError') return '错误'
  if (status.type !== 'active') return '就绪'
  if (status.activeFlags.includes('waitingOnApproval') || status.activeFlags.includes('waitingOnUserInput')) return '等待操作'
  return '工作中'
}

function sumDurations(values: Array<number | null | undefined>): number {
  return values.reduce<number>((total, value) => total + (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0), 0)
}

function formatUsdDollars(value: number): string {
  if (value > 0 && value < 0.01) return '<$0.01'
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false })}`
}

function formatTokens(value: number): string {
  if (value < 1_000) return String(Math.round(value))
  if (value < 100_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K`
  if (value < 1_000_000) return `${Math.round(value / 1_000)}K`
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}
