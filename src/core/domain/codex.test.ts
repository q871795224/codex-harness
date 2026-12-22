import { describe, expect, it } from 'vitest'
import {
  DEFAULT_FONT_SIZE,
  DEFAULT_FONT_SIZES,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  emptyThreadDetail,
  isActive,
  itemText,
  normalizeFontSize,
  normalizeFontSizePreferences,
  normalizeFollowUpMode,
  normalizeSendShortcut,
  normalizeSidebarWidth,
  normalizeTheme,
  queueText,
  parseGeneratedThreadTitle,
  parseThreadCreditUsage,
  rebaseSandboxPolicy,
  sortThreads,
  sortArchivedThreads,
  sortWorkspaces,
  sortWorkspacesByRecentThread,
  textInput,
  threadTitle,
  withInitialThreadPreview,
  threadsOlderThan,
  touchThreadActivity,
  type Thread,
  type Workspace,
} from './codex'

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: 'thread-1',
    preview: '默认预览',
    cwd: '/workspace',
    name: null,
    createdAt: 0,
    updatedAt: 0,
    recencyAt: null,
    status: { type: 'idle' },
    ephemeral: false,
    canAcceptDirectInput: true,
    ...overrides,
  }
}

function makeWorkspace(root: string): Workspace {
  return {
    root,
    checkoutRoot: root,
    name: root.split('/').at(-1) ?? root,
    branch: null,
    sha: null,
    createdAt: 0,
    lastOpenedAt: 0,
  }
}

describe('threadTitle', () => {
  it('prefers a non-empty user supplied name', () => {
    expect(threadTitle(makeThread({ name: '  修复登录问题  ' }))).toBe('修复登录问题')
  })

  it('falls back to preview and then the new-thread label', () => {
    expect(threadTitle(makeThread({ name: ' ', preview: '首次请求' }))).toBe('首次请求')
    expect(threadTitle(makeThread({ name: null, preview: '  ' }))).toBe('新会话')
  })
})

describe('withInitialThreadPreview', () => {
  it('fills only an empty preview from the first user text', () => {
    const empty = makeThread({ name: '手动标题', preview: '' })
    expect(withInitialThreadPreview(empty, '  修复\n登录问题  ')).toEqual({
      ...empty,
      preview: '修复 登录问题',
    })
    expect(withInitialThreadPreview(makeThread({ preview: '已有预览' }), '新消息').preview).toBe('已有预览')
    expect(withInitialThreadPreview(empty, '   ')).toBe(empty)
  })
})

describe('emptyThreadDetail', () => {
  it('creates a usable blank detail for a just-started thread', () => {
    const thread = makeThread({ id: 'new-thread', status: { type: 'idle' } })
    expect(emptyThreadDetail(thread)).toEqual({
      thread,
      turns: [],
      items: [],
      nextTurnsCursor: null,
      activeTurnId: null,
      foreignActive: false,
      runtimeWorkspaceRoots: ['/workspace'],
      sandbox: null,
      activePermissionProfile: null,
      model: null,
      threadSettings: null,
      tokenUsage: null,
      costUsd: null,
    })
  })
})

describe('thread runtime context', () => {
  it('rebases workspace write access without losing unrelated extra roots', () => {
    expect(rebaseSandboxPolicy({
      type: 'workspaceWrite',
      writableRoots: ['/repo/old', '/shared'],
      networkAccess: true,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    }, '/repo/old', '/repo/worktree')).toEqual({
      type: 'workspaceWrite',
      writableRoots: ['/repo/worktree', '/shared'],
      networkAccess: true,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    })
  })

  it('normalizes a generated title to one safe line', () => {
    expect(parseGeneratedThreadTitle('## “修复 worktree 权限。”\n额外说明')).toBe('修复 worktree 权限')
    expect(parseGeneratedThreadTitle('   ')).toBeNull()
  })
})

describe('thread credit usage', () => {
  it.each([
    [{ nativeUsageUsdMicros: '1030000' }, { creditsMicros: null, usdMicros: null, nativeUsdMicros: 1_030_000 }],
    [{ estimatedUsageUsdMicros: 1030000 }, { creditsMicros: null, usdMicros: 1_030_000, nativeUsdMicros: null }],
    [{ estimatedUsageCreditsMicros: 'invalid', nativeUsageUsdMicros: 0 }, { creditsMicros: null, usdMicros: null, nativeUsdMicros: 0 }],
  ])('retains dollar amounts independently of missing or invalid credits: %j', (threadUsage, expected) => {
    expect(parseThreadCreditUsage({ threadUsage })).toEqual(expected)
  })

  it('rejects invalid monetary values without fabricating zero', () => {
    expect(parseThreadCreditUsage({ threadUsage: {
      estimatedUsageCreditsMicros: null, nativeUsageUsdMicros: -1, estimatedUsageUsdMicros: 'not a number',
    } })).toBeNull()
    expect(parseThreadCreditUsage({ threadUsage: {
      estimatedUsageCreditsMicros: 0, nativeUsageUsdMicros: -1, estimatedUsageUsdMicros: Infinity,
    } })).toEqual({ creditsMicros: 0, usdMicros: null, nativeUsdMicros: null })
  })

  it('reads numeric and serialized micro-credit values from account usage', () => {
    expect(parseThreadCreditUsage({
      threadUsage: { estimatedUsageCreditsMicros: '1250000', estimatedUsageUsdMicros: 42000 },
    })).toEqual({ creditsMicros: 1_250_000, usdMicros: 42_000, nativeUsdMicros: null })
  })

  it('reads native dollar usage independently of zero credit estimates', () => {
    expect(parseThreadCreditUsage({
      threadUsage: { estimatedUsageCreditsMicros: 0, estimatedUsageUsdMicros: 0, nativeUsageUsdMicros: '6025165' },
    })).toEqual({ creditsMicros: 0, usdMicros: 0, nativeUsdMicros: 6_025_165 })
  })

  it('returns null when thread usage is unavailable', () => {
    expect(parseThreadCreditUsage({ summary: {} })).toBeNull()
    expect(parseThreadCreditUsage({ threadUsage: { estimatedUsageCreditsMicros: 'invalid' } })).toBeNull()
  })
})

describe('normalizeFontSize', () => {
  it('keeps a whole-pixel value within the supported range', () => {
    expect(normalizeFontSize(16.4)).toBe(16)
    expect(normalizeFontSize(MIN_FONT_SIZE - 4)).toBe(MIN_FONT_SIZE)
    expect(normalizeFontSize(MAX_FONT_SIZE + 4)).toBe(MAX_FONT_SIZE)
  })

  it('migrates the former three size choices', () => {
    expect(normalizeFontSize('compact')).toBe(14)
    expect(normalizeFontSize('standard')).toBe(DEFAULT_FONT_SIZE)
    expect(normalizeFontSize('large')).toBe(16)
    expect(normalizeFontSize('unexpected')).toBe(DEFAULT_FONT_SIZE)
  })
})

describe('normalizeSidebarWidth', () => {
  it('uses the default for invalid values and clamps valid widths', () => {
    expect(normalizeSidebarWidth(undefined)).toBe(284)
    expect(normalizeSidebarWidth(120)).toBe(214)
    expect(normalizeSidebarWidth(500)).toBe(480)
    expect(normalizeSidebarWidth(284.7)).toBe(285)
  })
})

describe('normalizeFontSizePreferences', () => {
  it('keeps independently saved area values', () => {
    expect(normalizeFontSizePreferences({
      fontSizes: { navigation: 14, conversation: 17, settings: 16, plugins: 18 },
    })).toEqual({ navigation: 14, conversation: 17, settings: 16, plugins: 18 })
  })

  it('migrates the former global size without changing each area baseline', () => {
    expect(normalizeFontSizePreferences({ fontSize: 'large' })).toEqual({
      navigation: 14,
      conversation: 16,
      settings: 16,
      plugins: 16,
    })
    expect(normalizeFontSizePreferences({ fontSizes: { conversation: 17 } })).toEqual({
      ...DEFAULT_FONT_SIZES,
      conversation: 17,
    })
  })
})

describe('display and keyboard preferences', () => {
  it('uses stable defaults for unknown stored values', () => {
    expect(normalizeTheme('dark')).toBe('dark')
    expect(normalizeTheme('system')).toBe('light')
    expect(normalizeSendShortcut('enter')).toBe('enter')
    expect(normalizeSendShortcut('shift-enter')).toBe('mod-enter')
    expect(normalizeFollowUpMode('interject')).toBe('interject')
    expect(normalizeFollowUpMode('queue')).toBe('queue')
    expect(normalizeFollowUpMode('unknown')).toBe('interject')
  })
})

describe('thread content helpers', () => {
  it('extracts user text in message order', () => {
    const hint = '<harness-relay-provider>当前新建子会话类型为Auto，按常规规则选择执行方。</harness-relay-provider>'
    expect(itemText({ type: 'userMessage', content: [textInput('任务'), textInput(hint)] })).toBe('任务')
    expect(itemText({ type: 'userMessage', content: [textInput(hint)] })).toBe(hint)
    expect(itemText({ type: 'userMessage', content: [textInput('第一段'), textInput('第二段')] })).toBe('第一段\n第二段')
  })

  it('uses text for non-user items and joins queued inputs', () => {
    expect(itemText({ type: 'agentMessage', text: '回复内容' })).toBe('回复内容')
    expect(queueText({ id: 'queue-1', input: [textInput('继续'), textInput('执行')], clientUserMessageId: 'message-1' })).toBe('继续\n执行')
  })

  it('keeps attachment-only queue entries visible without leaking full paths', () => {
    expect(queueText({
      id: 'queue-2',
      input: [
        { type: 'localImage', path: '/private/tmp/design.png' },
        { type: 'mention', name: 'requirements.pdf', path: '/private/tmp/requirements.pdf' },
      ],
      clientUserMessageId: 'message-2',
    })).toBe('2 个附件')
  })
})

describe('isActive', () => {
  it('only treats active thread statuses as active', () => {
    expect(isActive({ type: 'active', activeFlags: ['waitingOnApproval'] })).toBe(true)
    expect(isActive({ type: 'idle' })).toBe(false)
  })
})

describe('thread list activity', () => {
  it('orders each archive pin group by archive time regardless of activity or runtime status', () => {
    const threads = [
      makeThread({ id: 'old-unpinned', archivedAt: 10, recencyAt: 999, updatedAt: 999, status: { type: 'active', activeFlags: [] } }),
      makeThread({ id: 'new-pinned', archivedAt: 30, recencyAt: 1 }),
      makeThread({ id: 'old-pinned', archivedAt: 20, recencyAt: 999 }),
      makeThread({ id: 'new-unpinned', archivedAt: 40, recencyAt: 1 }),
    ]
    expect(sortArchivedThreads(threads, ['old-pinned', 'new-pinned']).map(t => t.id))
      .toEqual(['new-pinned', 'old-pinned', 'new-unpinned', 'old-unpinned'])
    const touched = threads.map(t => touchThreadActivity(t, 5000))
    expect(sortArchivedThreads(touched, ['old-pinned', 'new-pinned']).map(t => t.id))
      .toEqual(['new-pinned', 'old-pinned', 'new-unpinned', 'old-unpinned'])
    expect(threads[0].id).toBe('old-unpinned')
  })

  it('keeps missing archive dates last and equal archive dates stable when activity changes', () => {
    const a = makeThread({ id: 'a', archivedAt: 10, recencyAt: 999 })
    const b = makeThread({ id: 'b', archivedAt: 10, recencyAt: 1 })
    const unknown = makeThread({ id: 'unknown', recencyAt: 5000 })
    expect(sortArchivedThreads([unknown, b, a]).map(t => t.id)).toEqual(['a', 'b', 'unknown'])
    expect(sortArchivedThreads([b, a, unknown]).map(t => t.id)).toEqual(['a', 'b', 'unknown'])
  })

  it('pins active threads only in recent mode and respects explicit manual order', () => {
    const active = makeThread({ id: 'active', updatedAt: 10, recencyAt: 10, status: { type: 'active', activeFlags: [] } })
    const idle = makeThread({ id: 'idle', updatedAt: 20, recencyAt: 20 })

    expect(sortThreads([idle, active], 'recent', []).map((thread) => thread.id)).toEqual(['active', 'idle'])
    expect(sortThreads([idle, active], 'manual', ['idle', 'active']).map((thread) => thread.id)).toEqual(['idle', 'active'])
  })

  it('puts newly discovered threads above the saved manual order', () => {
    const old = makeThread({ id: 'old', updatedAt: 10 })
    const newer = makeThread({ id: 'newer', updatedAt: 20 })
    const newest = makeThread({ id: 'newest', updatedAt: 30 })

    expect(sortThreads([old, newest, newer], 'manual', ['old']).map((thread) => thread.id))
      .toEqual(['newest', 'newer', 'old'])
  })

  it('keeps a user-pinned thread above the normal sort result', () => {
    const active = makeThread({ id: 'active', updatedAt: 30, recencyAt: 30, status: { type: 'active', activeFlags: [] } })
    const pinned = makeThread({ id: 'pinned', updatedAt: 10, recencyAt: 10 })
    const recent = makeThread({ id: 'recent', updatedAt: 20, recencyAt: 20 })

    expect(sortThreads([active, pinned, recent], 'recent', [], ['pinned']).map((thread) => thread.id))
      .toEqual(['pinned', 'active', 'recent'])
    expect(sortThreads([active, pinned, recent], 'manual', ['recent', 'active'], ['pinned']).map((thread) => thread.id))
      .toEqual(['pinned', 'recent', 'active'])
  })

  it('updates both server timestamps when local turn activity arrives', () => {
    const touched = touchThreadActivity(makeThread({ updatedAt: 10, recencyAt: 12 }), 30)

    expect(touched.updatedAt).toBe(30)
    expect(touched.recencyAt).toBe(30)
  })
})

describe('threadsOlderThan', () => {
  it('uses recency when available and leaves sessions at the cutoff untouched', () => {
    const cutoff = 1_700_000_000
    const oldByRecency = makeThread({ id: 'old-by-recency', updatedAt: cutoff + 10, recencyAt: cutoff - 1 })
    const oldByUpdate = makeThread({ id: 'old-by-update', updatedAt: cutoff - 1, recencyAt: null })
    const atCutoff = makeThread({ id: 'at-cutoff', updatedAt: cutoff, recencyAt: null })

    expect(threadsOlderThan([oldByRecency, oldByUpdate, atCutoff], cutoff).map((thread) => thread.id))
      .toEqual(['old-by-recency', 'old-by-update'])
  })
})

describe('sortWorkspacesByRecentThread', () => {
  it('orders a recent-workspace view by each workspace’s newest session', () => {
    const alpha = makeWorkspace('/work/alpha')
    const beta = makeWorkspace('/work/beta')
    const gamma = makeWorkspace('/work/gamma')
    const threads = [
      makeThread({ id: 'alpha-old', updatedAt: 10, recencyAt: 10 }),
      makeThread({ id: 'alpha-new', updatedAt: 30, recencyAt: 30 }),
      makeThread({ id: 'beta', updatedAt: 20, recencyAt: null }),
    ]

    expect(sortWorkspacesByRecentThread(
      [alpha, beta, gamma],
      threads,
      { 'alpha-old': alpha.root, 'alpha-new': alpha.root, beta: beta.root },
    ).map((workspace) => workspace.root)).toEqual([alpha.root, beta.root, gamma.root])
  })

  it('keeps the saved workspace order when recency is tied or unavailable', () => {
    const alpha = makeWorkspace('/work/alpha')
    const beta = makeWorkspace('/work/beta')
    const threads = [
      makeThread({ id: 'alpha', updatedAt: 20, recencyAt: null }),
      makeThread({ id: 'beta', updatedAt: 20, recencyAt: 20 }),
    ]

    expect(sortWorkspacesByRecentThread(
      [beta, alpha],
      threads,
      { alpha: alpha.root, beta: beta.root },
    ).map((workspace) => workspace.root)).toEqual([beta.root, alpha.root])
  })
})

describe('sortWorkspaces', () => {
  it('keeps pinned workspaces above both stable and recent workspace order', () => {
    const alpha = makeWorkspace('/work/alpha')
    const beta = makeWorkspace('/work/beta')
    const gamma = makeWorkspace('/work/gamma')
    const threads = [
      makeThread({ id: 'alpha', updatedAt: 30, recencyAt: 30 }),
      makeThread({ id: 'beta', updatedAt: 20, recencyAt: 20 }),
    ]

    expect(sortWorkspaces(
      [alpha, beta, gamma],
      'stable',
      threads,
      { alpha: alpha.root, beta: beta.root },
      [gamma.root],
    ).map((workspace) => workspace.root)).toEqual([gamma.root, alpha.root, beta.root])

    expect(sortWorkspaces(
      [alpha, beta, gamma],
      'recent',
      threads,
      { alpha: alpha.root, beta: beta.root },
      [gamma.root],
    ).map((workspace) => workspace.root)).toEqual([gamma.root, alpha.root, beta.root])
  })
})
