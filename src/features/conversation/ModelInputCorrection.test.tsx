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
  return { ...actual, runtime: { ...actual.runtime, correctInput: vi.fn() } }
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
  type('请检察。'); await tick()
  expect(runtime.correctInput).toHaveBeenCalledTimes(1)
  type('请检察。我正在写第二句')
  input().setSelectionRange(9, 9)
  await act(async () => response.resolve([{ before: '检察', after: '检查' }]))
  expect(input().value).toBe('请检查。我正在写第二句')
  expect(input().selectionStart).toBe(9)
  expect(container.querySelector('.composer-corrected-text')?.textContent).toBe('查')
})

it('does not wait for a model before sending and rejects late results even for identical new text', async () => {
  const response = deferred(); vi.mocked(runtime.correctInput).mockReturnValueOnce(response.promise)
  const send = vi.fn().mockResolvedValue(undefined)
  await act(async () => render(<Composer {...props} onSend={send} />))
  type('请检察。'); await tick()
  await act(async () => fireEvent.keyDown(input(), { key: 'Enter' }))
  expect(send).toHaveBeenCalledTimes(1)
  expect(input().value).toBe('')
  type('请检察。')
  await act(async () => response.resolve([{ before: '检察', after: '检查' }]))
  expect(input().value).toBe('请检察。')
})

it('rejects results after a manual edit or a session change', async () => {
  const response = deferred(); vi.mocked(runtime.correctInput).mockReturnValueOnce(response.promise)
  const { rerender } = await act(async () => render(<Composer {...props} />))
  type('请检察。'); await tick()
  type('请核对。')
  rerender(<Composer {...props} threadId="two" />)
  await act(async () => response.resolve([{ before: '检察', after: '检查' }]))
  expect(input().value).toBe('请核对。')
})

it('waits for IME commits and defers an in-flight result until composition ends', async () => {
  const response = deferred(); vi.mocked(runtime.correctInput).mockReturnValueOnce(response.promise)
  await act(async () => render(<Composer {...props} />))
  fireEvent.compositionStart(input()); type('请检察。'); await tick(2000)
  expect(runtime.correctInput).not.toHaveBeenCalled()
  fireEvent.compositionEnd(input()); await tick()
  expect(runtime.correctInput).toHaveBeenCalledTimes(1)
  fireEvent.compositionStart(input()); type('请检察。正在组词')
  await act(async () => response.resolve([{ before: '检察', after: '检查' }]))
  expect(input().value).toBe('请检察。正在组词')
  fireEvent.compositionEnd(input()); await tick()
  expect(input().value).toBe('请检查。正在组词')
})

it('checks an unfinished voice/manual fragment at rest but does not retry a failed sentence', async () => {
  vi.mocked(runtime.correctInput).mockRejectedValueOnce(new Error('offline'))
  await act(async () => render(<Composer {...props} />))
  type('智能访问'); await tick(1199)
  expect(runtime.correctInput).not.toHaveBeenCalled()
  await tick(1)
  expect(runtime.correctInput).toHaveBeenCalledTimes(1)
  await tick(10_000)
  expect(runtime.correctInput).toHaveBeenCalledTimes(1)
  expect(input().value).toBe('智能访问')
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
  await act(async () => render(<Composer {...props} initialDraft={{ text: '请检察。', attachments: [], collapsedPastes: [] }} />))
  await tick(3000)
  type('请检察。下一句。'); await tick(3000)
  expect(runtime.correctInput).not.toHaveBeenCalled()
})
