// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { UserMessageContent } from './UserMessageContent'
import { saveMessageReferences } from './messageReferences'
import type { UserInput } from '../../core/domain/codex'

const mocks = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  open: vi.fn().mockResolvedValue(undefined),
  read: vi.fn(),
}))
vi.mock('../../core/runtime/bridge', () => ({ runtime: {
  getAppState: vi.fn(async (key: string) => mocks.storage.get(key) ?? null),
  setAppState: vi.fn(async (key: string, value: string) => { mocks.storage.set(key, value) }),
  openWorkspacePath: mocks.open,
  readMarkdownImage: mocks.read,
} }))
beforeEach(() => {
  vi.stubGlobal('crypto', { subtle: { digest: async (_algorithm: string, bytes: Uint8Array) => bytes.buffer } })
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:message-image')
    static revokeObjectURL = vi.fn()
  })
  mocks.storage.clear()
  mocks.open.mockClear()
  mocks.read.mockReset().mockResolvedValue(new ArrayBuffer(4))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('restores selected file tags after remount and opens the exact path; manual paths remain text', async () => {
  const text = 'a.ts a.ts'
  const content: UserInput[] = [{ type: 'text', text, text_elements: [] }]
  await saveMessageReferences('one', content, [{ kind: 'file', start: 0, end: 4, path: '/repo/a.ts' }])
  const item = { type: 'userMessage', clientId: 'one', content }
  const first = render(<UserMessageContent item={item} text={text} cwd="/repo" />)
  await screen.findByRole('button', { name: '[a.ts]' })
  first.unmount()
  render(<UserMessageContent item={item} text={text} cwd="/repo" />)
  const tag = await screen.findByRole('button', { name: '[a.ts]' })
  expect(screen.getAllByRole('button')).toHaveLength(1)
  expect(tag.title).toBe('/repo/a.ts')
  fireEvent.click(tag)
  expect(mocks.open).toHaveBeenCalledWith('goland', '/repo', '/repo/a.ts')
})

it('keeps pasted content available on expansion and raw mode, without duplicate image attachments', async () => {
  const text = '[Image #1] pasted content'
  const content: UserInput[] = [{ type: 'localImage', path: '/tmp/shot.png' }, { type: 'text', text, text_elements: [] }]
  await saveMessageReferences('two', content, [{ kind: 'image', start: 0, end: 10, path: '/tmp/shot.png' }, { kind: 'paste', start: 11, end: text.length }])
  const item = { type: 'userMessage', clientId: 'two', content }
  const { container, rerender } = render(<UserMessageContent item={item} text={text} cwd="/repo" />)
  await waitFor(() => expect(container.querySelector('details')).not.toBeNull())
  const chip = screen.getByRole('button', { name: '[shot.png]' })
  expect(mocks.read).not.toHaveBeenCalled()
  fireEvent.click(chip)
  const image = await screen.findByRole('img', { name: 'shot.png' })
  expect(container.contains(image)).toBe(true)
  expect(mocks.read).toHaveBeenCalledWith('/tmp/shot.png', '/repo')
  expect(mocks.open).not.toHaveBeenCalled()
  expect(chip.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(chip)
  expect(screen.queryByRole('img')).toBeNull()
  expect(container.querySelector('details')!.textContent).toContain('pasted content')
  rerender(<UserMessageContent item={item} text={text} cwd="/repo" raw />)
  expect(container.querySelector('pre')?.textContent).toBe(text)
})

it('previews an older local attachment without saved references and preserves its literal path', async () => {
  const path = '/tmp/100% 截图.png'
  const content: UserInput[] = [{ type: 'localImage', path }]
  render(<UserMessageContent item={{ type: 'userMessage', content }} text="" cwd={null} />)
  fireEvent.click(screen.getByRole('button', { name: '[100% 截图.png]' }))
  const image = await screen.findByRole('img', { name: '100% 截图.png' })
  expect(mocks.read).toHaveBeenCalledWith(path, undefined)
  expect(image.getAttribute('src')).toBe('blob:message-image')
  fireEvent.load(image)
  fireEvent.click(screen.getByRole('button', { name: '查看大图：100% 截图.png' }))
  expect(screen.getByRole('dialog', { name: '查看图片：100% 截图.png' })).toBeTruthy()
  expect(mocks.open).not.toHaveBeenCalled()
})

it('can still open a local image through the system if the preview fails', async () => {
  mocks.read.mockRejectedValueOnce(new Error('无法预览'))
  const content: UserInput[] = [{ type: 'localImage', path: '/tmp/shot.png' }]
  render(<UserMessageContent item={{ type: 'userMessage', content }} text="" cwd="/repo" />)
  fireEvent.click(screen.getByRole('button', { name: '[shot.png]' }))
  expect(await screen.findByRole('status')).toHaveProperty('textContent', '图片加载失败：无法预览')
  fireEvent.click(screen.getByRole('button', { name: '用系统应用打开' }))
  expect(mocks.open).toHaveBeenCalledWith('goland', '/repo', '/tmp/shot.png')
})

it('previews URL image attachments without asking the runtime to read a local file', async () => {
  const url = 'https://example.com/shot.png'
  const content: UserInput[] = [{ type: 'image', url }]
  render(<UserMessageContent item={{ type: 'userMessage', content }} text="" cwd="/repo" />)
  fireEvent.click(screen.getByRole('button', { name: '[图片]' }))
  expect((await screen.findByRole('img', { name: '图片' })).getAttribute('src')).toBe(url)
  expect(mocks.read).not.toHaveBeenCalled()
})

it('does not decorate manually typed paths without metadata', async () => {
  await act(async () => { render(<UserMessageContent item={{ type: 'userMessage', clientId: 'plain' }} text="/repo/a.ts $demo" cwd="/repo" />) })
  expect(screen.queryByRole('button')).toBeNull()
})
