import { describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { runtime } from './bridge'
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue({}) }))
describe('Superbot IPC', () => {
  it('uses the UI-only native resolution command with the expected task identity', async () => {
    await runtime.relaySuperbotAction('superbot:a', 'task-1', 'continue', '补充')
    expect(invoke).toHaveBeenCalledWith('relay_superbot_action', { threadId: 'superbot:a', taskId: 'task-1', action: 'continue', message: '补充' })
  })
  it.each(['repair', 'forward', 'preview', 'codex'] as const)('binds %s to the cloud task', async action => {
    await runtime.relaySuperbotAction('superbot:a', 'task-1', action)
    expect(invoke).toHaveBeenCalledWith('relay_superbot_action', { threadId: 'superbot:a', taskId: 'task-1', action, message: null })
  })
  it('sends only a typed request to the native Collab client', async () => {
    const request = { type: 'send' as const, id: 'remote', content: 'hello', run_config: { model: 'test', thinking_level: 'high' } }
    await runtime.superbotRequest(request)
    expect(invoke).toHaveBeenCalledWith('superbot_request', { request })
  })
})

it('separates local reference reads and writes from Collab requests', async () => {
  const locator = { threadId: 'superbot:one', turnId: 'turn', itemId: 'item' }
  const message = { name: '云端', role: 'user' as const, text: '原文' }
  await runtime.saveSuperbotReference(locator, message)
  expect(invoke).toHaveBeenLastCalledWith('superbot_message_reference', { locator, message })
  await runtime.readSuperbotReference(locator)
  expect(invoke).toHaveBeenLastCalledWith('superbot_message_reference', { locator, message: null })
})
