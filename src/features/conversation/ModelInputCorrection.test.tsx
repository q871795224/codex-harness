// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Composer } from './Composer'
import { runtime } from '../../core/runtime/bridge'
import type { ModelReplacement } from '../../core/input-correction/model'

const { settings } = vi.hoisted(() => ({ settings: { enabled: false, quotes: false, modelEnabled: true, rules: [] } }))
vi.mock('../../core/input-correction/settings', () => ({ useCorrectionSettings: () => settings, loadCorrectionSettings: vi.fn().mockResolvedValue(undefined), addReplacement: vi.fn() }))
vi.mock('../../core/runtime/bridge', async importOriginal => {
  const actual = await importOriginal<typeof import('../../core/runtime/bridge')>()
  return { ...actual, runtime: { ...actual.runtime, correctInput: vi.fn(), recordClientDiagnostic: vi.fn().mockResolvedValue(undefined) } }
})
const props = {
  threadId: 'one', disabled: false, working: false, foreignActive: false, busy: false, contextUsage: null,
  workspaceRoot: null, sendShortcut: 'enter' as const, focusRequest: 0, models: [],
  settings: { model: 'test', effort: 'high', serviceTier: null, approvalPolicy: 'never' as const, approvalsReviewer: 'user' as const, sandboxMode: 'danger-full-access' as const },
  rawMode: false, followUpMode: 'queue' as const, onSettingsChange: vi.fn(), onFollowUpModeChange: vi.fn(), onSend: vi.fn(), onCommand: vi.fn(), onStop: vi.fn(),
}
const input = () => screen.getByPlaceholderText('给 Codex 发送消息') as HTMLTextAreaElement
const type = (value: string) => fireEvent.change(input(), { target: { value } })
async function tick(ms = 0) { await act(async () => { vi.advanceTimersByTime(ms) }) }
function deferred() {
  let resolve!: (value: ModelReplacement[]) => void
  const promise = new Promise<ModelReplacement[]>(done => { resolve = done })
  return { promise, resolve }
}
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(0); vi.clearAllMocks(); settings.modelEnabled = true
  vi.mocked(runtime.correctInput).mockReset().mockImplementation(() => new Promise(() => {}))
})
afterEach(() => { cleanup(); vi.useRealTimers() })

it('corrects the preceding sentence while typing later text and preserves the current caret/highlight', async () => {
  const response = deferred(); vi.mocked(runtime.correctInput).mockReturnValueOnce(response.promise)
  const { container } = await act(async () => render(<Composer {...props} />))
  type('请先检察。'); await tick()
  expect(runtime.correctInput).toHaveBeenCalledTimes(1)
  type('请先检察。我正在写第二句')
  input().setSelectionRange(9, 9)
  await act(async () => response.resolve([{ before: '检察', after: '检查' }]))
  expect(input().value).toBe('请先检查。我正在写第二句')
  expect(input().selectionStart).toBe(9)
  expect(container.querySelector('.composer-corrected-text')?.textContent).toBe('查')
})

it('does not wait for a model before sending and rejects late results even for identical new text', async () => {
  const response = deferred(); vi.mocked(runtime.correctInput).mockReturnValueOnce(response.promise)
  const send = vi.fn().mockResolvedValue(undefined)
  await act(async () => render(<Composer {...props} onSend={send} />))
  type('请先检察。'); await tick()
  await act(async () => fireEvent.keyDown(input(), { key: 'Enter' }))
  expect(send).toHaveBeenCalledTimes(1)
  expect(input().value).toBe('')
  type('请先检察。')
  await act(async () => response.resolve([{ before: '检察', after: '检查' }]))
  expect(input().value).toBe('请先检察。')
  expect(correctionLogs()).toEqual(expect.arrayContaining([expect.objectContaining({ event: 'result.discarded', reason: 'stale_ticket' })]))
})

it('rejects results after a manual edit or a session change', async () => {
  const response = deferred(); vi.mocked(runtime.correctInput).mockReturnValueOnce(response.promise)
  const { rerender } = await act(async () => render(<Composer {...props} />))
  type('请先检察。'); await tick()
  type('请先核对。')
  rerender(<Composer {...props} threadId="two" />)
  await act(async () => response.resolve([{ before: '检察', after: '检查' }]))
  expect(input().value).toBe('请先核对。')
  expect(correctionLogs()).toEqual(expect.arrayContaining([expect.objectContaining({ event: 'result.discarded', reason: 'scope_changed' })]))
})

it('waits for IME commits and defers an in-flight result until composition ends', async () => {
  const response = deferred(); vi.mocked(runtime.correctInput).mockReturnValueOnce(response.promise)
  await act(async () => render(<Composer {...props} />))
  fireEvent.compositionStart(input()); type('请先检察。'); await tick(2000)
  expect(runtime.correctInput).not.toHaveBeenCalled()
  fireEvent.compositionEnd(input()); await tick()
  expect(runtime.correctInput).toHaveBeenCalledTimes(1)
  fireEvent.compositionStart(input()); type('请先检察。正在组词')
  await act(async () => response.resolve([{ before: '检察', after: '检查' }]))
  expect(input().value).toBe('请先检察。正在组词')
  fireEvent.compositionEnd(input()); await tick()
  expect(input().value).toBe('请先检查。正在组词')
})

it('waits for punctuation even after a long pause but does not retry a failed sentence', async () => {
  vi.mocked(runtime.correctInput).mockRejectedValueOnce(new Error('offline'))
  await act(async () => render(<Composer {...props} />))
  type('智能访问'); await tick(10000)
  expect(runtime.correctInput).not.toHaveBeenCalled()
  type('智能访问\n'); await tick()
  expect(runtime.correctInput).toHaveBeenCalledTimes(1)
  await tick(10_000)
  expect(runtime.correctInput).toHaveBeenCalledTimes(1)
  expect(input().value).toBe('智能访问\n')
})

it('protects pasted text and a manually restored deletion when more text is typed', async () => {
  const response = deferred(), later = deferred(); vi.mocked(runtime.correctInput).mockReturnValueOnce(response.promise).mockReturnValueOnce(later.promise)
  await act(async () => render(<Composer {...props} />))
  fireEvent.paste(input(), { clipboardData: { types: ['text/plain'], getData: () => '私密粘贴' } })
  type('私密粘贴'); await tick()
  expect(runtime.correctInput).not.toHaveBeenCalled()
  type('私密粘贴。还有有什么。'); await tick()
  expect(JSON.stringify(vi.mocked(runtime.correctInput).mock.calls)).not.toContain('私密粘贴')
  await act(async () => response.resolve([{ before: '还有有', after: '还有' }]))
  expect(input().value).toBe('私密粘贴。还有什么。')
  type('私密粘贴。还有有什么。'); await tick(2000)
  await act(async () => later.resolve([{ before: '还有有', after: '还有' }]))
  expect(input().value).toBe('私密粘贴。还有有什么。')
})

it('does not contact the gateway for restored drafts or when the switch is off', async () => {
  settings.modelEnabled = false
  await act(async () => render(<Composer {...props} initialDraft={{ text: '请先检察。', attachments: [], collapsedPastes: [] }} />))
  await tick(3000)
  type('请先检察。下一句。'); await tick(3000)
  expect(runtime.correctInput).not.toHaveBeenCalled()
})

const correctionLogs = () => vi.mocked(runtime.recordClientDiagnostic).mock.calls.map(([entry]) => entry).filter(entry => entry.area === 'input-correction')

it('correlates calls and applied edits without logging draft or proposal text', async () => {
  vi.mocked(runtime.correctInput).mockResolvedValueOnce([{ before: '检察', after: '检查' }])
  await act(async () => render(<Composer {...props} />))
  type('私密草稿请先检察'); await tick(299)
  expect(runtime.correctInput).not.toHaveBeenCalled()
  type('私密草稿请先检察。'); await tick()
  const logs = correctionLogs()
  expect(logs.map(entry => entry.event)).toEqual(['request.started', 'request.completed', 'result.applied'])
  const trace = { attemptId: expect.any(String), threadId: 'one' }
  expect(runtime.correctInput).toHaveBeenCalledWith(expect.any(Object), trace)
  expect(new Set(logs.map(entry => entry.attemptId)).size).toBe(1)
  expect(logs[0]).toMatchObject({ ...trace, context: { fragmentChars: 9 } })
  expect(logs[2].context).toMatchObject({ proposalCount: 1, appliedCount: 1 })
  expect(JSON.stringify(logs)).not.toMatch(/私密|检察|检查/)
})

it('records classified failures without raw error details and tolerates log failures', async () => {
  vi.mocked(runtime.correctInput).mockRejectedValueOnce(new Error('Compass 请求超时 private-key'))
  vi.mocked(runtime.recordClientDiagnostic).mockRejectedValue(new Error('disk full'))
  await act(async () => render(<Composer {...props} />))
  type('请先检察。'); await tick()
  expect(correctionLogs()).toEqual(expect.arrayContaining([expect.objectContaining({ event: 'request.failed', errorCode: 'timeout', durationMs: expect.any(Number) })]))
  expect(JSON.stringify(correctionLogs())).not.toContain('private-key')
  expect(input().value).toBe('请先检察。')
  vi.mocked(runtime.recordClientDiagnostic).mockResolvedValue(undefined)
})

it.each([
  { proposals: [], reason: 'no_edits' },
  { proposals: [{ before: '不存在', after: '修改' }], reason: 'validation_rejected' },
])('records the reason when no proposal is applied: $reason', async ({ proposals, reason }) => {
  vi.mocked(runtime.correctInput).mockResolvedValueOnce(proposals)
  await act(async () => render(<Composer {...props} />))
  type('请先检察。'); await tick()
  expect(correctionLogs()).toEqual(expect.arrayContaining([expect.objectContaining({ event: 'result.discarded', reason })]))
})

it('shows a deleted duplicate and an insertion, and undoes each without touching later text', async () => {
  vi.mocked(runtime.correctInput).mockResolvedValueOnce([
    { before: '再再用', after: '再用' }, { before: '试几', after: '试试几' },
  ])
  await act(async () => render(<Composer {...props} />))
  type('再再用试几天。'); await tick()
  expect(input().value).toBe('再用试试几天。')
  const review = screen.getByRole('list', { name: '纠正记录' })
  expect(review.querySelector('del')?.textContent).toBe('再')
  expect(review.textContent).toContain('删除再再用试试→再用试试')
  expect(review.textContent).toContain('补入')
  const marker = document.querySelector<HTMLElement>('.composer-corrected-text:empty')!
  vi.spyOn(marker, 'getClientRects').mockReturnValue([{ left: 42, right: 42, top: 10, bottom: 30 }] as unknown as DOMRectList)
  fireEvent.mouseMove(input(), { clientX: 40, clientY: 22 })
  expect(screen.getByRole('tooltip', { name: '纠正前的原文' }).textContent).toBe('原文：再')
  type('前缀再用试试几天。')
  type('前缀再用试试几天。继续写')
  fireEvent.click(screen.getByRole('button', { name: '撤销第 1 处纠正' }))
  expect(input().value).toBe('前缀再再用试试几天。继续写')
  expect(review.querySelector('ins')?.textContent).toBe('试')
  fireEvent.click(screen.getByRole('button', { name: '撤销第 1 处纠正' }))
  expect(input().value).toBe('前缀再再用试几天。继续写')
  expect(screen.queryByRole('list', { name: '纠正记录' })).toBeNull()
  expect(props.onSend).not.toHaveBeenCalled()
})

it('retires deletion records after manual restoration and draft clearing', async () => {
  vi.mocked(runtime.correctInput).mockResolvedValue([{ before: '再再用', after: '再用' }])
  await act(async () => render(<Composer {...props} />))
  type('再再用几天。'); await tick()
  expect(input().value).toBe('再用几天。')
  type('再再用几天。')
  expect(screen.queryByRole('list', { name: '纠正记录' })).toBeNull()
  await tick(2000)
  expect(input().value).toBe('再再用几天。')
  type(''); await tick()
  expect(screen.queryByRole('list', { name: '纠正记录' })).toBeNull()
})

it('keeps a deferred correction visible and undoable after a second sentence is corrected', async () => {
  const first = deferred()
  vi.mocked(runtime.correctInput).mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce([{ before: '咱村', after: '暂存' }])
  const { container } = await act(async () => render(<Composer {...props} />))
  type('开个子会话合适一下吧\n'); await tick()
  fireEvent.compositionStart(input())
  type('开个子会话合适一下吧\n然后')
  await act(async () => first.resolve([{ before: '合适', after: '核实' }]))
  fireEvent.compositionEnd(input()); await tick()
  expect(input().value).toBe('开个子会话核实一下吧\n然后')
  type(input().value + '之前咱村的两个事情也开子会话吧\n'); await tick(2000)
  expect(input().value).toContain('之前暂存的')
  expect([...container.querySelectorAll('.composer-corrected-text')].map(node => node.textContent)).toEqual(['核实', '暂存'])
  expect(screen.getAllByRole('listitem')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: '撤销第 1 处纠正' }))
  expect(input().value).toBe('开个子会话合适一下吧\n然后之前暂存的两个事情也开子会话吧\n')
})
