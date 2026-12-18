import type { Thread } from '../../core/domain/codex'

// Alternate distant hues so neighboring families remain distinct under a subtle tint.
// Blue, green, violet, yellow, cyan. Avoid red, which suggests execution failure.
export const THREAD_FAMILY_HUES = [224, 132, 280, 50, 184] as const

/** Keep family colors through sorting, filtering and workspace/provider navigation. */
export function threadFamilyColors(threads: Thread[], previous: ReadonlyMap<string, number> = new Map()) {
  const byId = new Map(threads.map(thread => [thread.id, thread]))
  const familyByThread = new Map<string, string>()
  const providers = new Map<string, string>()
  for (const thread of threads) {
    if (!thread.harnessRelay && !thread.harnessRelayParent) continue
    let root = thread
    const visited = new Set([thread.id])
    while (root.harnessRelayParent && !visited.has(root.harnessRelayParent)) {
      const parent = byId.get(root.harnessRelayParent)
      if (!parent) break
      root = parent
      visited.add(root.id)
    }
    const family = root.harnessRelayParent && !visited.has(root.harnessRelayParent)
      ? root.harnessRelayParent : root.id
    familyByThread.set(thread.id, family)
    // A cross-provider child belongs to its parent's color region, even if filtered out.
    providers.set(family, byId.get(family)?.provider ?? (family.startsWith('claude:') ? 'claude' : family.startsWith('superbot:') ? 'superbot' : root.provider ?? 'codex'))
  }

  const assignments = new Map(previous)
  const usage = new Map<string, number[]>()
  for (const [family, provider] of providers) {
    const counts = usage.get(provider) ?? Array<number>(THREAD_FAMILY_HUES.length).fill(0)
    const color = previous.get(family)
    if (color !== undefined) counts[color]++
    usage.set(provider, counts)
  }
  for (const [family, provider] of providers) {
    if (assignments.has(family)) continue
    const counts = usage.get(provider)!
    const color = counts.indexOf(Math.min(...counts))
    assignments.set(family, color)
    counts[color]++
  }
  const colors = new Map([...familyByThread].map(([id, family]) => [id, assignments.get(family)!]))
  return { assignments, colors }
}
