import { describe, expect, it } from 'vitest'
import type { Thread, ThreadTokenUsage, Turn, Workspace } from '../../core/domain/codex'
import {
  CONVERSATION_STAT_DEFINITIONS,
  conversationStatSegments,
  defaultConversationStatsPreferences,
  normalizeConversationStatsPreferences,
} from './conversationStatsConfig'

const tokenUsage: ThreadTokenUsage = {
  total: {
    totalTokens: 12_000,
    inputTokens: 10_000,
    cachedInputTokens: 7_500,
    cacheWriteInputTokens: 600,
    outputTokens: 2_000,
    reasoningOutputTokens: 900,
  },
  last: {
    totalTokens: 4_000,
    inputTokens: 3_200,
    cachedInputTokens: 2_400,
    cacheWriteInputTokens: 100,
    outputTokens: 800,
    reasoningOutputTokens: 300,
  },
  modelContextWindow: 20_000,
}

const turn: Turn = {
  id: 'turn-1',
  items: [],
  status: 'completed',
  error: null,
  startedAt: 1,
  completedAt: 3,
  durationMs: 2_000,
}

const thread: Thread = {
  id: 'thread-1', preview: '', cwd: '/repo', name: null, createdAt: 1, updatedAt: 2, recencyAt: 2,
  status: { type: 'active', activeFlags: [] }, ephemeral: false, canAcceptDirectInput: true,
  gitInfo: { branch: 'feature/stats', sha: 'abc' },
}

const workspace: Workspace = {
  root: '/repo', checkoutRoot: '/repo', name: 'codex-harness', branch: 'feature/stats', sha: 'abc',
  createdAt: 1, lastOpenedAt: 2,
}

describe('conversation stats preferences', () => {
  it('provides every available field once and restores new fields after older saved preferences', () => {
    const defaults = defaultConversationStatsPreferences()
    expect(defaults.items.map((item) => item.id)).toEqual(CONVERSATION_STAT_DEFINITIONS.map((definition) => definition.id))

    expect(normalizeConversationStatsPreferences({
      items: [
        { id: 'credits', visible: true },
        { id: 'activity', visible: false },
        { id: 'credits', visible: false },
        { id: 'removed-field', visible: true },
      ],
    }).items.slice(0, 2)).toEqual([
      { id: 'usd', visible: true },
      { id: 'activity', visible: false },
    ])
  })

  it.each([
    [true, false, true],
    [false, true, true],
    [true, true, true],
    [false, false, false],
  ])('merges legacy credit visibility %s and dollar visibility %s into one cost field', (credits, usd, visible) => {
    const migrated = normalizeConversationStatsPreferences({ items: [
      { id: 'credits', visible: credits },
      { id: 'activity', visible: false },
      { id: 'usd', visible: usd },
    ] })
    expect(migrated.items.filter((item) => item.id === 'usd')).toEqual([{ id: 'usd', visible }])
    expect(migrated.items[0]).toEqual({ id: 'usd', visible })
    expect(migrated.items.some((item) => String(item.id) === 'credits')).toBe(false)
    expect(normalizeConversationStatsPreferences(migrated)).toEqual(migrated)
  })

  it('renders only enabled fields with real values and preserves configured order', () => {
    const preferences = normalizeConversationStatsPreferences({
      items: [
        { id: 'usd', visible: true },
        { id: 'contextUsage', visible: true },
        { id: 'cacheHitRate', visible: true },
        { id: 'activity', visible: false },
      ],
    })
    const segments = conversationStatSegments(preferences, {
      turns: [turn],
      items: [{ turnId: turn.id, item: { id: 'tool-1', type: 'commandExecution', durationMs: 1_500 } }],
      tokenUsage,
      creditUsage: { creditsMicros: 1_250_000, usdMicros: 250_000, nativeUsdMicros: null },
      thread,
      workspace,
      taskPlan: null,
    })

    expect(segments.slice(0, 3).map((segment) => segment.text)).toEqual([
      '$0.25',
      '上下文 4K / 20K · 20%',
      '缓存命中 75%',
    ])
    expect(segments.some((segment) => segment.id === 'activity')).toBe(false)
  })

  it('omits enabled fields when the App Server has no value for them', () => {
    const preferences = normalizeConversationStatsPreferences({ items: [{ id: 'usd', visible: true }] })
    expect(conversationStatSegments(preferences, {
      turns: [turn],
      items: [],
      tokenUsage: null,
      creditUsage: { creditsMicros: 0, usdMicros: null, nativeUsdMicros: null },
      thread: null,
      workspace: null,
      taskPlan: null,
    }).some((segment) => segment.id === 'usd')).toBe(false)
  })

  it('renders no footer for a new thread even when account usage reports zero credits', () => {
    const preferences = defaultConversationStatsPreferences()
    expect(conversationStatSegments(preferences, {
      turns: [],
      items: [],
      tokenUsage: null,
      creditUsage: { creditsMicros: 0, usdMicros: 0, nativeUsdMicros: 0 },
      thread,
      workspace,
      taskPlan: null,
    })).toEqual([])
  })

  it.each([
    ['loading', '费用查询中…'],
    ['unavailable', '费用暂不可用'],
    ['error', '费用查询失败'],
  ] as const)('makes %s cost visible instead of silently omitting it', (costStatus, text) => {
    const segments = conversationStatSegments(defaultConversationStatsPreferences(), {
      turns: [turn], items: [], tokenUsage, creditUsage: null, costStatus,
      thread, workspace, taskPlan: null,
    })
    expect(segments.find(segment => segment.id === 'usd')?.text).toBe(text)
  })

  it('shows the entire relay cost only when every amount is available', () => {
    const preferences = defaultConversationStatsPreferences()
    const data = {
      turns: [turn], items: [], tokenUsage,
      costUsd: 0.2, creditUsage: null, taskPlan: null,
      thread: { ...thread, id: 'claude:relay', harnessRelay: true }, workspace,
    }
    const costText = (priced: number) => conversationStatSegments(preferences, {
      ...data,
      relayChildCost: { count: 2, priced, estimated: 0, usd: 0.8 },
    }).find(segment => segment.id === 'usd')?.text
    expect(costText(2)).toBe('整组 $1.00 · 路由 $0.20 · 子会话 $0.80')
    expect(costText(1)).toBe('整组待齐 · 路由 $0.20 · 子会话 $0.80（1/2 个已查到）')
  })

  it.each([{ stale: 7 }, { unavailable: true }])('does not present retained group costs as a verified total: %j', (state) => {
    const segments = conversationStatSegments(defaultConversationStatsPreferences(), {
      turns: [turn], items: [], tokenUsage, creditUsage: null,
      costUsd: 16.87, relayChildCost: { count: 12, priced: 12, estimated: 0, usd: 12.644388, ...state },
      thread: { ...thread, id: 'claude:relay', harnessRelay: true }, workspace, taskPlan: null,
    })
    const usd = segments.find(segment => segment.id === 'usd')!
    expect(usd.text).toBe(`整组待核对 · 路由 $16.87 · 子会话 $12.64（${'stale' in state ? '7 个待核对' : '待更新'}）`)
    expect(usd.title).not.toContain('路由占')
  })

  it('marks retained amounts as stale when a refresh fails', () => {
    const segments = conversationStatSegments(defaultConversationStatsPreferences(), {
      turns: [turn], items: [], tokenUsage,
      creditUsage: { creditsMicros: 0, usdMicros: null, nativeUsdMicros: 1_030_000 },
      costStatus: 'error', costUpdatedAt: 1_000,
      thread, workspace, taskPlan: null,
    })
    expect(segments.find(segment => segment.id === 'usd')?.text).toBe('$1.03（待更新）')
    expect(segments.find(segment => segment.id === 'usd')?.title).toContain('上次查询')
  })

  it.each([
    [0, '$0.00'],
    [1, '<$0.01'],
    [4_200, '<$0.01'],
    [7_714, '<$0.01'],
    [9_999, '<$0.01'],
    [10_000, '$0.01'],
    [434_819, '$0.43'],
    [999_999, '$1.00'],
    [1_005_000, '$1.01'],
    [6_025_165, '$6.03'],
    [33_654_355, '$33.65'],
  ])('renders native dollar usage %s with the agreed two-decimal format', (nativeUsdMicros, text) => {
    const segments = conversationStatSegments(defaultConversationStatsPreferences(), {
      turns: [turn], items: [], tokenUsage, costUsd: null,
      creditUsage: { creditsMicros: 0, usdMicros: 0, nativeUsdMicros },
      thread, workspace, taskPlan: null,
    })
    expect(segments.find((segment) => segment.id === 'usd')?.text).toBe(text)
    expect(segments.some((segment) => String(segment.id) === 'credits')).toBe(false)
  })

  it('keeps native zero usage ahead of a nonzero credit-based dollar estimate', () => {
    const segments = conversationStatSegments(defaultConversationStatsPreferences(), {
      turns: [turn], items: [], tokenUsage,
      creditUsage: { creditsMicros: 1, usdMicros: 1_000_000, nativeUsdMicros: 0 },
      thread, workspace, taskPlan: null,
    })
    expect(segments.find((segment) => segment.id === 'usd')?.text).toBe('$0.00')
  })

  it('formats App Server and workspace status fields after conversation activity starts', () => {
    const preferences = normalizeConversationStatsPreferences({ items: [
      { id: 'projectName', visible: true },
      { id: 'gitBranch', visible: true },
      { id: 'runState', visible: true },
      { id: 'taskProgress', visible: true },
      { id: 'usedTokens', visible: true },
    ] })
    const segments = conversationStatSegments(preferences, {
      turns: [turn], items: [], tokenUsage, creditUsage: null, thread, workspace,
      taskPlan: [
        { step: '定位问题', status: 'completed' },
        { step: '修改实现', status: 'inProgress' },
        { step: '验证', status: 'pending' },
      ],
    })
    expect(segments.slice(0, 5).map((segment) => segment.text)).toEqual([
      '项目 codex-harness',
      '分支 feature/stats',
      '状态 工作中',
      '任务 1/3 · 修改实现',
      '已用 12K tok',
    ])
  })
})
