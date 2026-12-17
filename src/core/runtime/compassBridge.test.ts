import { expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { runtime } from './bridge'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

it('writes credentials without returning them and uses a dedicated connection test', async () => {
  vi.mocked(invoke).mockResolvedValueOnce(true).mockResolvedValueOnce('test-model')
  expect(await runtime.compassHasKey()).toBe(true)
  expect(await runtime.saveCompassModel('test-model')).toBe('test-model')
  await runtime.saveCompassKey('fake-key')
  await runtime.probeCompass('responses')
  await runtime.probeCompass('chatCompletions')
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ['compass_has_key'],
    ['compass_save_model', { model: 'test-model' }],
    ['compass_save_key', { apiKey: 'fake-key' }],
    ['compass_probe', { api: 'responses' }],
    ['compass_probe', { api: 'chatCompletions' }],
  ])
})

it('uses the bounded input correction command with a typed edit response', async () => {
  const edits = [{ before: '智能', after: '只能' }]
  vi.mocked(invoke).mockResolvedValueOnce(edits)
  expect(await runtime.correctInput({ text: '智能访问', context: '只读上下文' })).toEqual(edits)
  expect(invoke).toHaveBeenLastCalledWith('input_correction', { input: { text: '智能访问', context: '只读上下文' } })
})

it('passes correction trace metadata beside the bounded model input', async () => {
  const input = { text: '智能访问', context: '前文' }
  const trace = { attemptId: 'attempt-1', threadId: 'thread-1' }
  vi.mocked(invoke).mockResolvedValueOnce([])
  await runtime.correctInput(input, trace)
  expect(invoke).toHaveBeenLastCalledWith('input_correction', { input, ...trace })
})
