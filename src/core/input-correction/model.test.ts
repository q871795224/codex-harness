import { expect, it } from 'vitest'
import { ModelCorrectionDraft, modelProtectedRanges, sentenceRanges } from './model'

it('checks complete sentences while typing and waits for idle on trailing text', () => {
  const draft = new ModelCorrectionDraft()
  draft.update('请检察。下一句', [])
  const first = draft.next(false)!
  expect(first.text).toBe('请检察。')
  expect(draft.next(false)).toBeNull()
  expect(draft.next(true)?.text).toBe('下一句')
})

it('keeps an earlier request valid through later typing and preserves duplicate words elsewhere', () => {
  const draft = new ModelCorrectionDraft()
  draft.update('请检察。', [])
  const ticket = draft.next(false)!
  draft.update('请检察。后面也要检察。', [])
  expect(draft.replacements(ticket, [{ before: '检察', after: '检查' }])?.text).toBe('请检查。后面也要检察。')
})

it('invalidates edited sentences even if the original text is later restored', () => {
  const draft = new ModelCorrectionDraft()
  draft.update('请检察。', [])
  const ticket = draft.next(false)!
  draft.update('请核对。', [])
  draft.update('请检察。', [])
  expect(draft.replacements(ticket, [{ before: '检察', after: '检查' }])).toBeNull()
})

it('invalidates an unfinished sentence when typing extends its meaning at the end', () => {
  const draft = new ModelCorrectionDraft()
  draft.update('智能访问', [])
  const ticket = draft.next(true)!
  draft.update('智能访问控制系统', [])
  expect(draft.replacements(ticket, [{ before: '智能', after: '只能' }])).toBeNull()
})

it('rejects an old sentence when a prefix is joined to it or its previous separator is removed', () => {
  const draft = new ModelCorrectionDraft()
  draft.update('智能。', [])
  const ticket = draft.next(false)!
  draft.update('人工智能。', [])
  expect(draft.replacements(ticket, [{ before: '智能', after: '只能' }])).toBeNull()
  const other = new ModelCorrectionDraft()
  other.update('人工。智能。', [])
  other.next(false)
  const second = other.next(false)!
  other.update('人工智能。', [])
  expect(other.replacements(second, [{ before: '智能', after: '只能' }])).toBeNull()
})

it('moves anchors when text is inserted before an in-flight sentence', () => {
  const draft = new ModelCorrectionDraft()
  draft.update('请检察。', [])
  const ticket = draft.next(false)!
  draft.update('新的一句。请检察。', [])
  expect(draft.replacements(ticket, [{ before: '检察', after: '检查' }])?.text).toBe('新的一句。请检查。')
})

it('does not loop on programmatic corrections and rechecks a no-op with new later context only once', () => {
  const draft = new ModelCorrectionDraft()
  draft.update('绘画任务。', [])
  const first = draft.next(false)!
  expect(draft.replacements(first, [])).toBeNull()
  draft.update('绘画任务。这里指 Codex 会话。', [])
  expect(draft.next(true)?.text).toBe('这里指 Codex 会话。')
  const reconsider = draft.next(true)!
  expect(reconsider.text).toBe('绘画任务。')
  expect(reconsider.input.context).toContain('Codex 会话')
  const corrected = draft.replacements(reconsider, [{ before: '绘画', after: '会话' }])!
  draft.applied(reconsider, corrected.text, corrected.edits)
  expect(draft.next(true)).toBeNull()
})

it('redacts pasted data, code and paths from both target and context', () => {
  const draft = new ModelCorrectionDraft()
  const text = '私密粘贴。请检察 `/tmp/private` 和 /Users/person/file。'
  draft.update(text, [{ start: 0, end: 4 }])
  const ticket = draft.next(false)!
  expect(ticket.input.text).not.toContain('private')
  expect(ticket.input.context).not.toContain('私密粘贴')
  expect(ticket.input.text).not.toContain('/Users/person')
  expect(ticket.input.text).toContain('请检察')
})

it('blocks manual restoration, technical renames, numeric guesses and hidden characters', () => {
  const draft = new ModelCorrectionDraft()
  draft.update('检察 sync 与 gpt 6 luna 的 3.97 版本。', [{ start: 0, end: 2 }])
  const ticket = draft.next(false)!
  for (const edit of [
    { before: '检察', after: '检查' }, { before: 'sync', after: 'async' },
    { before: 'gpt 6 luna', after: 'GPT-6.1 Sol' }, { before: '3.97', after: '3.97.0' },
    { before: '版本', after: '版\u200b本' },
  ]) expect(draft.replacements(ticket, [edit])).toBeNull()
})

it('trims unchanged context so a typo beside an unchanged version remains correctable', () => {
  const draft = new ModelCorrectionDraft()
  draft.update('急于 2.9.5 的分支。', [])
  const result = draft.replacements(draft.next(false)!, [{ before: '急于 2.9.5 的分支', after: '基于 2.9.5 的分支' }])!
  expect(result.text).toBe('基于 2.9.5 的分支。')
  expect(result.edits).toEqual([{ start: 0, end: 1, before: '急', after: '基' }])
})

it('handles non-BMP text and zero-width deletion ranges without breaking UTF-16 offsets', () => {
  const draft = new ModelCorrectionDraft()
  draft.update('🐟还有有什么。', [])
  const result = draft.replacements(draft.next(false)!, [{ before: '还有有', after: '还有' }])!
  expect(result.text).toBe('🐟还有什么。')
  expect(result.edits[0]).toMatchObject({ start: 4, end: 4, before: '有', after: '' })
})

it('ignores punctuation inside protected URIs and versions, and bounds large drafts', () => {
  const text = '看 https://example.test/a?b=1 和 v3.97。然后再检察。'
  const spans = sentenceRanges(text, modelProtectedRanges(text))
  expect(spans.map(s => text.slice(s.start, s.end))).toEqual(['看 https://example.test/a?b=1 和 v3.97。', '然后再检察。'])
  const draft = new ModelCorrectionDraft(); draft.update('文'.repeat(12_001), [])
  expect(draft.next(true)).toBeNull()
})
