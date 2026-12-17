import { describe, expect, it, vi } from 'vitest'
import type { JsonObject } from '../domain/codex'
import { createThreadModelSettingsRequest, ThreadModelSettingsSaveError } from './threadModelSettings'

function fixture() {
  const database = new Map<string, string>()
  const native = {
    request: vi.fn(async (_method: string, _params: JsonObject): Promise<unknown> => ({ thread: { id: 'a' }, model: 'astra', reasoningEffort: 'medium', serviceTier: null })),
    read: vi.fn(async (key: string) => database.get(key) ?? null),
    write: vi.fn(async (key: string, value: string) => { database.set(key, value) }),
  }
  return { database, native, request: createThreadModelSettingsRequest(native) }
}

describe('per-session model selection', () => {
  it('restores the initial effective model after restart without depending on a turn', async () => {
    const { native, request, database } = fixture()
    await request('thread/start', { cwd: '/repo', developerInstructions: 'private' })
    expect(JSON.parse(database.get('threadModelSettings.v1:a')!)).toEqual({ model: 'astra', effort: 'medium', serviceTier: null })
    const params = { threadId: 'a', cwd: '/repo', excludeTurns: true, initialTurnsPage: { limit: 5 } }
    await createThreadModelSettingsRequest(native)('thread/resume', params)
    expect(native.request).toHaveBeenLastCalledWith('thread/resume', {
      ...params, model: 'astra', serviceTier: null, config: { model_reasoning_effort: 'medium' },
    })
  })

  it('remembers an unsent model change, effort-only changes and clearing the service tier independently per session', async () => {
    const { native, request } = fixture()
    await request('thread/settings/update', { threadId: 'a', model: 'sol', effort: 'high', serviceTier: 'fast' })
    await request('thread/settings/update', { threadId: 'b', model: 'astra', effort: 'persistent' })
    await request('thread/settings/update', { threadId: 'a', effort: 'medium', serviceTier: null })
    const restarted = createThreadModelSettingsRequest(native)
    await restarted('thread/resume', { threadId: 'a' })
    expect(native.request).toHaveBeenLastCalledWith('thread/resume', { threadId: 'a', model: 'sol', config: { model_reasoning_effort: 'medium' }, serviceTier: null })
    await restarted('thread/resume', { threadId: 'b' })
    expect(native.request).toHaveBeenLastCalledWith('thread/resume', { threadId: 'b', model: 'astra', config: { model_reasoning_effort: 'persistent' } })
    expect(native.request.mock.calls.some(([method]) => method === 'turn/start')).toBe(false)
  })

  it('lets native history recover legacy sessions and stores the result without inferring a default', async () => {
    const { native, request, database } = fixture()
    await request('thread/resume', { threadId: 'legacy' })
    expect(native.request).toHaveBeenLastCalledWith('thread/resume', { threadId: 'legacy' })
    expect(JSON.parse(database.get('threadModelSettings.v1:legacy')!)).toEqual({ model: 'astra', effort: 'medium', serviceTier: null })
  })

  it('does not save rejected selections or private request fields', async () => {
    const { native, request, database } = fixture()
    await request('thread/settings/update', { threadId: 'a', model: 'astra', cwd: '/private', developerInstructions: 'private' })
    native.request.mockRejectedValueOnce(new Error('unavailable'))
    await expect(request('thread/settings/update', { threadId: 'a', model: 'missing' })).rejects.toThrow('unavailable')
    expect(JSON.parse(database.get('threadModelSettings.v1:a')!)).toEqual({ model: 'astra' })
  })

  it('serializes an in-flight selection ahead of resume', async () => {
    const { native, request } = fixture()
    let finish!: () => void
    native.request.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({}) }))
    const update = request('thread/settings/update', { threadId: 'a', model: 'sol', effort: 'high' })
    await vi.waitFor(() => expect(finish).toBeDefined())
    const resume = request('thread/resume', { threadId: 'a' })
    expect(native.request).toHaveBeenCalledTimes(1)
    finish()
    await Promise.all([update, resume])
    expect(native.request).toHaveBeenLastCalledWith('thread/resume', { threadId: 'a', model: 'sol', config: { model_reasoning_effort: 'high' } })
  })

  it('inherits the selected model in forks and lets explicit overrides win', async () => {
    const { native, request, database } = fixture()
    await request('thread/settings/update', { threadId: 'a', model: 'astra', effort: 'medium', serviceTier: 'fast' })
    native.request.mockResolvedValueOnce({ thread: { id: 'child' }, model: 'sol', reasoningEffort: 'high', serviceTier: null })
    await request('thread/fork', { threadId: 'a', lastTurnId: 'turn', model: 'sol', serviceTier: null, config: { model_reasoning_effort: 'high', other: true } })
    expect(native.request).toHaveBeenLastCalledWith('thread/fork', { threadId: 'a', lastTurnId: 'turn', model: 'sol', serviceTier: null, config: { model_reasoning_effort: 'high', other: true } })
    expect(JSON.parse(database.get('threadModelSettings.v1:child')!)).toEqual({ model: 'sol', effort: 'high', serviceTier: null })
  })

  it('skips ephemeral threads and clears preferences only after successful deletion', async () => {
    const { native, request, database } = fixture()
    await request('thread/start', { ephemeral: true, model: 'luna' })
    expect(database.size).toBe(0)
    await request('thread/settings/update', { threadId: 'a', model: 'astra' })
    native.request.mockRejectedValueOnce(new Error('busy'))
    await expect(request('thread/delete', { threadId: 'a' })).rejects.toThrow('busy')
    expect(JSON.parse(database.get('threadModelSettings.v1:a')!)).toEqual({ model: 'astra' })
    await request('thread/delete', { threadId: 'a' })
    expect(database.get('threadModelSettings.v1:a')).toBe('{}')
  })

  it('does not replay preferences for a different history or path', async () => {
    const { native, request } = fixture()
    await request('thread/settings/update', { threadId: 'a', model: 'astra' })
    const params = { threadId: 'a', path: '/other/history' }
    await request('thread/resume', params)
    expect(native.request).toHaveBeenLastCalledWith('thread/resume', params)
  })

  it.each(['null', '[]', 'broken', '{"model":42,"serviceTier":false}'])('ignores malformed preferences: %s', async raw => {
    const { native, request, database } = fixture()
    database.set('threadModelSettings.v1:a', raw)
    await request('thread/resume', { threadId: 'a' })
    expect(native.request).toHaveBeenLastCalledWith('thread/resume', { threadId: 'a' })
  })

  it('reports a persistence failure after the native selection has been accepted', async () => {
    const { native, request } = fixture()
    native.write.mockRejectedValueOnce(new Error('disk full'))
    await expect(request('thread/settings/update', { threadId: 'a', model: 'sol' })).rejects.toBeInstanceOf(ThreadModelSettingsSaveError)
  })
})
