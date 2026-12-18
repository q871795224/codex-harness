import { describe, expect, it } from 'vitest'
import type { Thread } from '../../core/domain/codex'
import { threadFamilyColors, THREAD_FAMILY_HUES } from './threadFamilyColors'

function thread(id: string, extra: Partial<Thread> = {}): Thread {
  return { id, name: id, preview: '', cwd: '/repo', createdAt: 1, updatedAt: 1, recencyAt: 1,
    status: { type: 'idle' }, ephemeral: false, canAcceptDirectInput: true, ...extra }
}

describe('thread family colors', () => {
  it('separates consecutive palette entries by at least 80 degrees of hue', () => {
    const hues = [...THREAD_FAMILY_HUES]
    for (let i = 1; i < hues.length; i++) {
      const distance = Math.abs(hues[i] - hues[i - 1])
      expect(Math.min(distance, 360 - distance)).toBeGreaterThanOrEqual(80)
    }
  })

  it('distinguishes seven parents per provider and shares colors with cross-provider children', () => {
    const parents = ['codex', 'claude', 'superbot'].flatMap(provider =>
      THREAD_FAMILY_HUES.map((_, i) => thread(`${provider}:${i}`, { provider: provider as Thread['provider'] })))
    const child = thread('child', { harnessRelayParent: 'claude:0' })
    const { colors } = threadFamilyColors([...parents, child])
    for (const provider of ['codex', 'claude', 'superbot']) {
      expect(new Set(parents.filter(t => t.provider === provider).map(t => colors.get(t.id))).size).toBe(7)
    }
    expect(colors.get('child')).toBe(colors.get('claude:0'))
    expect(colors.get('codex:0')).toBe(colors.get('claude:0'))
  })

  it('retains colors on reorder, new messages, new parents, filtering and parent restoration', () => {
    const parent = thread('parent'), other = thread('other')
    const child = thread('child', { harnessRelayParent: parent.id, cwd: '/other' })
    const first = threadFamilyColors([parent, other, child])
    const reordered = threadFamilyColors([thread('new'), { ...other, updatedAt: 999 }, child, parent], first.assignments)
    for (const item of [parent, child, other]) expect(reordered.colors.get(item.id)).toBe(first.colors.get(item.id))
    expect(new Set(reordered.colors.values()).size).toBe(3)
    const filtered = threadFamilyColors([child], reordered.assignments)
    expect(filtered.colors.get(child.id)).toBe(first.colors.get(parent.id))
    const restored = threadFamilyColors([other, parent, child], filtered.assignments)
    expect(restored.colors).toEqual(first.colors)
  })

  it('cycles the palette evenly after it is exhausted and follows nested parent links', () => {
    const parents = Array.from({ length: 15 }, (_, i) => thread(`p${i}`))
    const child = thread('child', { harnessRelayParent: 'p0' })
    const grandchild = thread('grandchild', { harnessRelayParent: 'child' })
    const { colors } = threadFamilyColors([...parents, child, grandchild])
    expect(colors.get('grandchild')).toBe(colors.get('p0'))
    const counts = THREAD_FAMILY_HUES.map((_, color) => parents.filter(t => colors.get(t.id) === color).length)
    expect(Math.max(...counts) - Math.min(...counts)).toBe(1)
  })
})
