import { afterEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { runtime } from './bridge'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }))
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks() })
const trace = { attemptId: 'fixture-read', trigger: 'running_poll' }
function completed() {
  return vi.mocked(invoke).mock.calls.filter(([name]) => name === 'record_client_diagnostic')
    .map(([, args]) => (args as { diagnostic: Record<string, unknown> }).diagnostic)
    .find(entry => entry.event === 'read.completed')!
}

it('persists numeric response evidence, missing fields and the selected dollar source without raw content', async () => {
  vi.spyOn(runtime, 'request').mockResolvedValue({
    threadUsage: { nativeUsageUsdMicros: '1030000', secret: 'must-not-log', groups: [{ text: 'must-not-log' }] },
    authorization: 'must-not-log',
  })
  expect(await runtime.readThreadCreditUsage('thread-a', trace)).toEqual({ creditsMicros: null, usdMicros: null, nativeUsdMicros: 1_030_000 })
  expect(runtime.request).toHaveBeenCalledWith('account/usage/read', { threadId: 'thread-a' })
  expect(completed()).toMatchObject({ area: 'codex-cost', threadId: 'thread-a', ...trace, context: {
    usageShape: 'object', parsed: true, source: 'native', selectedUsdMicros: 1_030_000,
    fields: { estimatedUsageCreditsMicros: { kind: 'missing', value: null }, nativeUsageUsdMicros: { kind: 'string', value: 1_030_000 } },
  } })
  expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toContain('must-not-log')
})

it.each([
  [{}, 'missing', 'no_thread_usage'],
  [{ threadUsage: null }, 'null', 'no_thread_usage'],
  [{ threadUsage: [] }, 'array', 'no_thread_usage'],
  [{ threadUsage: { nativeUsageUsdMicros: 'secret-value' } }, 'object', 'no_valid_amounts'],
  [{ threadUsage: { estimatedUsageCreditsMicros: 0 } }, 'object', 'no_dollar_amount'],
])('distinguishes missing and invalid cost data from zero: %j', async (response, usageShape, reason) => {
  vi.spyOn(runtime, 'request').mockResolvedValue(response)
  await runtime.readThreadCreditUsage('thread-a', trace)
  expect(completed()).toMatchObject({ context: { usageShape, reason, source: 'unavailable', selectedUsdMicros: null } })
  expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toContain('secret-value')
})

it('records zero as a native value even when an estimated dollar value is nonzero', async () => {
  vi.spyOn(runtime, 'request').mockResolvedValue({ threadUsage: { nativeUsageUsdMicros: 0, estimatedUsageUsdMicros: 1_030_000 } })
  await runtime.readThreadCreditUsage('thread-a', trace)
  expect(completed()).toMatchObject({ context: { source: 'native', selectedUsdMicros: 0,
    fields: { estimatedUsageUsdMicros: { kind: 'number', value: 1_030_000 } } } })
})

it('records classified request failures with a correlation ID and rethrows for the UI', async () => {
  vi.spyOn(runtime, 'request').mockRejectedValue(new Error('socket failed: must-not-log'))
  await expect(runtime.readThreadCreditUsage('thread-a', trace)).rejects.toThrow('socket failed')
  expect(invoke).toHaveBeenCalledWith('record_client_diagnostic', { diagnostic: expect.objectContaining({
    ...trace, threadId: 'thread-a', event: 'read.failed', errorCode: 'connection_failed', durationMs: expect.any(Number),
  }) })
  expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toContain('must-not-log')
})

it('keeps a successful cost read usable if writing diagnostics fails', async () => {
  vi.spyOn(runtime, 'recordClientDiagnostic').mockRejectedValue(new Error('disk full'))
  vi.spyOn(runtime, 'request').mockResolvedValue({ threadUsage: { nativeUsageUsdMicros: 1_030_000 } })
  expect(await runtime.readThreadCreditUsage('thread-a', trace)).toMatchObject({ nativeUsdMicros: 1_030_000 })
})


it('gets all recorded relay child IDs through the native registry', async () => {
  vi.mocked(invoke).mockResolvedValueOnce(['visible-child', 'archived-child'])
  expect(await runtime.relayChildIds('claude:parent')).toEqual(['visible-child', 'archived-child'])
  expect(invoke).toHaveBeenCalledWith('relay_child_ids', { threadId: 'claude:parent' })
})
