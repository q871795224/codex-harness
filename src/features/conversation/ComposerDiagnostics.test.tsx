// @vitest-environment jsdom
import { useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtime } from '../../core/runtime/bridge'
import { ComposerTextarea } from './ComposerControls'

vi.mock('../../core/runtime/bridge', () => ({ runtime: { recordClientDiagnostic: vi.fn().mockResolvedValue(undefined) } }))
const log = vi.mocked(runtime.recordClientDiagnostic)
const send = vi.fn()
function Editor({ replacement }: { replacement?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const [value, setValue] = useState('')
  return <ComposerTextarea textareaRef={ref} diagnosticThreadId="thread-test" aria-label="editor"
    value={replacement ?? value} onChange={event => setValue(event.target.value)}
    sendShortcut="enter" onSendShortcut={send} />
}
const editor = () => screen.getByRole('textbox') as HTMLTextAreaElement
const entries = () => log.mock.calls.map(([entry]) => entry)
beforeEach(() => { vi.clearAllMocks(); log.mockResolvedValue(undefined) })
afterEach(() => { cleanup(); vi.useRealTimers() })

it('writes composition, focus, commit and programmatic updates through the existing diagnostic bridge', () => {
  const { rerender } = render(<Editor />)
  editor().focus()
  fireEvent.compositionStart(editor(), { data: '' })
  fireEvent.compositionUpdate(editor(), { data: 'p’i’n’' })
  fireEvent.input(editor(), { target: { value: 'p’i’n’' }, inputType: 'insertCompositionText', data: 'p’i’n’', isComposing: true })
  fireEvent.compositionEnd(editor(), { data: 'pin' })
  // Some WebKit/IME sequences send the final plain insert after compositionend.
  fireEvent.input(editor(), { target: { value: 'pin' }, inputType: 'insertText', data: 'pin' })
  rerender(<Editor replacement="修正后的文本" />)
  editor().blur()
  expect(entries().map(entry => entry.event)).toEqual([
    'attached', 'focus', 'compositionstart', 'compositionupdate', 'input', 'compositionend', 'input', 'value.updated', 'blur',
  ])
  const composingEdit = entries().find(entry => entry.event === 'input')!
  expect(composingEdit).toMatchObject({ area: 'composer-ime', threadId: 'thread-test', context: {
    composing: true, nativeComposing: true, chars: 6, rightQuotes: 3, dataChars: 6, editKind: 'insertCompositionText',
  } })
  expect(entries().find(entry => entry.event === 'value.updated')).toMatchObject({ context: { previousChars: 3, chars: 6 } })
  expect(entries().map(entry => entry.context!.sequence)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
  expect(editor().value).toBe('修正后的文本')
  expect(send).not.toHaveBeenCalled()
})

it('does not log typed contents, composition data, arbitrary edit types or printable keys', () => {
  render(<Editor />)
  const secret = 'sensitive-private-phrase'
  fireEvent.input(editor(), { target: { value: secret }, inputType: 'insertText', data: secret })
  expect(entries().map(entry => entry.event)).toEqual(['attached'])
  fireEvent.compositionStart(editor(), { data: secret })
  editor().dispatchEvent(new InputEvent('beforeinput', { bubbles: true, inputType: secret, data: secret, isComposing: true }))
  fireEvent.keyDown(editor(), { key: secret })
  fireEvent.keyDown(editor(), { key: 'Enter', isComposing: true, keyCode: 229 })
  expect(entries().find(entry => entry.event === 'beforeinput')).toMatchObject({ context: { editKind: 'other', dataChars: secret.length } })
  expect(JSON.stringify(entries())).not.toContain(secret)
  expect(entries().filter(entry => entry.event === 'control-key')).toHaveLength(1)
  expect(send).not.toHaveBeenCalled()
})

it('records apostrophe edits outside composition and preserves normal Enter behavior', () => {
  render(<Editor />)
  fireEvent.input(editor(), { target: { value: "xi'an" }, inputType: 'insertText', data: "'" })
  expect(entries().find(entry => entry.event === 'input')).toMatchObject({ context: { straightQuotes: 1, composing: false } })
  fireEvent.keyDown(editor(), { key: 'Enter' })
  expect(send).toHaveBeenCalledOnce()
  expect(editor().value).toBe("xi'an")
})

it('bounds event storms, reports suppression and resumes logging in the next window', () => {
  vi.useFakeTimers()
  render(<Editor />)
  fireEvent.compositionStart(editor())
  for (let i = 0; i < 240; i++) fireEvent.compositionUpdate(editor(), { data: 'p' })
  expect(log).toHaveBeenCalledTimes(200)
  act(() => { vi.advanceTimersByTime(10_000) })
  fireEvent.compositionEnd(editor(), { data: 'p' })
  expect(entries().at(-1)).toMatchObject({ event: 'compositionend', context: { suppressed: 42, composing: false } })
})

it('isolates write failures and removes observers when the editor unmounts', async () => {
  log.mockRejectedValue(new Error('disk unavailable'))
  const { unmount } = render(<Editor />)
  const node = editor()
  fireEvent.input(node, { target: { value: '正文' }, data: '正文', inputType: 'insertText' })
  fireEvent.keyDown(node, { key: 'Enter' })
  expect(send).toHaveBeenCalledOnce()
  expect(node.value).toBe('正文')
  unmount()
  const count = log.mock.calls.length
  fireEvent.compositionStart(node)
  expect(log).toHaveBeenCalledTimes(count)
  await act(async () => {})
})
