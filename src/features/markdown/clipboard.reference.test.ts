import { afterEach, expect, it, vi } from 'vitest'
import { writeClipboardAfter } from './clipboard'

afterEach(() => { vi.unstubAllGlobals() })

it('starts the WebKit clipboard operation during the click and supplies text only after persistence', async () => {
  class Item {
    constructor(public data: Record<string, Promise<Blob>>) {}
  }
  const write = vi.fn(async ([item]: Item[]) => (await item.data['text/plain']).text())
  vi.stubGlobal('navigator', { clipboard: { write } })
  vi.stubGlobal('ClipboardItem', Item)
  let finish!: () => void
  const pending = writeClipboardAfter('ref', new Promise(resolve => { finish = resolve }))
  expect(write).toHaveBeenCalledTimes(1)
  finish()
  await pending
  expect(await write.mock.results[0].value).toBe('ref')
  await expect(writeClipboardAfter('ref', Promise.reject(new Error('disk full')))).rejects.toThrow('disk full')
})
