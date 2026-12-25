import { useEffect, useState } from 'react'
import { runtime } from '../../core/runtime/bridge'
import { parseCard, rate, type Card, type Grade } from './cards'
import { progress } from './learning'

export function useStudyMaterial(cwd: string, active: boolean, today: string) {
  const [cards, setCards] = useState<Card[]>([])
  const [note, setNote] = useState(() => progress(null))
  const [revision, refresh] = useState(0)
  const [loading, setLoading] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  useEffect(() => {
    if (!cwd || !active) return
    let closed = false
    setLoading(true)
    const warnings: string[] = []
    async function load() {
      const text = await runtime.readStudyProgress(cwd).catch((e) => {
        warnings.push(String(e))
        return null
      })
      if (closed) return
      setNote(progress(text, today))
      const tree = await runtime.listHarnessFiles(cwd, [], 32768)
      const folder = tree.roots.find((n) => n.source === 'harness')?.children.find((n) => n.name === 'cards')
      const files = folder?.children.filter((n) => n.kind === 'file' && n.name.endsWith('.md')) ?? []
      const results: Card[] = []
      for (const file of files) {
        if (closed) return
        try {
          results.push(parseCard(file.path, await runtime.readHarnessFile(cwd, file.path, [])))
        } catch (e) {
          warnings.push(file.name + ' · ' + String(e))
        }
      }
      if (!closed) setCards(results.sort((a, b) => a.due.localeCompare(b.due)))
    }
    void load()
      .catch((e) => warnings.push(String(e)))
      .finally(() => {
        if (!closed) {
          setErrors(warnings)
          setLoading(false)
        }
      })
    return () => {
      closed = true
    }
  }, [cwd, revision, active, today])
  async function rateCard(card: Card, grade: Grade) {
    const updated = rate(card, grade)
    await runtime.writeHarnessFile(cwd, card.path, updated, [], 'codex', card.source)
    setCards((old) =>
      old.map((c) => (c.path === card.path ? parseCard(c.path, updated) : c)).sort((a, b) => a.due.localeCompare(b.due)),
    )
  }
  return { cards, note, loading, errors, reload: () => refresh((r) => r + 1), rateCard }
}
