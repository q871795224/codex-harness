// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CodexModel } from '../../core/domain/codex'
import { appServer } from '../../core/runtime/appServerClient'
import { runtime } from '../../core/runtime/bridge'
import { SessionLauncher } from '../../plugins/session-launcher'
import { ModelsSettings } from '../settings/SettingsDialog'
import { useCodexCore } from './useCodexCore'

vi.mock('../../core/runtime/bridge', () => ({ runtime: {
  listenEvents: vi.fn(async () => () => {}), getAppState: vi.fn(), setAppState: vi.fn(),
} }))
vi.mock('../../core/runtime/appServerClient', () => ({ appServer: {
  listModels: vi.fn(), readConfig: vi.fn(), listMcpServers: vi.fn(),
  updateThreadSettings: vi.fn(), writeConfigValue: vi.fn(),
} }))
vi.mock('../settings/ClaudeDefaultModelSettings', () => ({ ClaudeDefaultModelSettings: () => null }))

const key = 'codex.overrideRadarModel'
const saved = new Map<string, string>()
const models: CodexModel[] = ['gpt-6.1-sol', 'gpt-6.2-sol'].map(model => ({
  id: model, model, displayName: model, description: '', hidden: false,
  supportedReasoningEfforts: [{ reasoningEffort: 'high', description: '' }],
  defaultReasoningEffort: 'high', inputModalities: ['text'], isDefault: false,
}))
const radar = { modelTable: vi.fn(async () => ({ fetchedAt: 1, rows: [{
  group: 'reference' as const, model: 'gpt-6.1-sol', effort: 'high', score: 125,
  coverage: 4, requiredTasks: 4, price: 1, minutes: 1,
  bestScore: true, bestPrice: true, bestMinutes: true, automatic: false, defaultCursor: true,
}] })) }
const storage = { get: async () => null, set: vi.fn(async () => {}) }
const notifications = { publish: vi.fn() }

function Host({ threadId }: { threadId: string }) {
  const codex = useCodexCore()
  const settings = codex.settingsForThread(threadId)
  return <>
    <ModelsSettings codex={codex} claudeModels={[]} />
    <output aria-label="当前会话模型">{settings.model}/{settings.effort}</output>
    <SessionLauncher radar={radar} storage={storage} notifications={notifications}
      threadId={threadId} threadCwd={null} workspaceRoot={null} isNewThread
      models={codex.models} settings={settings} disabled={codex.loading}
      allowAutomaticModelSelection={codex.overrideRadarModel === false}
      onSettingsChange={patch => codex.updateThreadSettings(threadId, patch, false)} />
  </>
}

beforeEach(() => {
  vi.clearAllMocks()
  saved.clear()
  vi.mocked(runtime.getAppState).mockImplementation(async name => saved.get(name) ?? null)
  vi.mocked(runtime.setAppState).mockImplementation(async (name, value) => { saved.set(name, value) })
  vi.mocked(appServer.listModels).mockResolvedValue({ data: models, nextCursor: null })
  vi.mocked(appServer.readConfig).mockResolvedValue({ config: {
    model: 'gpt-6.2-sol', model_reasoning_effort: 'high', approval_policy: 'never', sandbox_mode: 'danger-full-access',
  } })
  vi.mocked(appServer.listMcpServers).mockResolvedValue({ data: [] })
  vi.mocked(appServer.updateThreadSettings).mockResolvedValue(undefined)
})
afterEach(cleanup)

it('waits for the saved override, keeps 6.2 Sol high across Radar refresh, and still permits a manual choice', async () => {
  let finishLoading!: (value: string) => void
  vi.mocked(runtime.getAppState).mockReturnValueOnce(new Promise(resolve => { finishLoading = resolve }))
  render(<Host threadId="radar-override-delayed" />)
  await screen.findByTitle('覆盖 4/4 道题')
  expect(appServer.updateThreadSettings).not.toHaveBeenCalled()
  await act(async () => { finishLoading('true') })
  const checkbox = screen.getByRole('checkbox', { name: /覆盖 Radar 自动选择/ }) as HTMLInputElement
  await waitFor(() => expect(checkbox.disabled).toBe(false))
  expect(checkbox.checked).toBe(true)
  expect(screen.getByLabelText('当前会话模型').textContent).toBe('gpt-6.2-sol/high')
  fireEvent.click(screen.getByRole('button', { name: '刷新 Radar 数据' }))
  await waitFor(() => expect(radar.modelTable).toHaveBeenCalledTimes(2))
  expect(appServer.updateThreadSettings).not.toHaveBeenCalled()
  expect(storage.set).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /6\.1 Sol.*high/ }))
  await waitFor(() => expect(appServer.updateThreadSettings).toHaveBeenCalledWith({
    threadId: 'radar-override-delayed', model: 'gpt-6.1-sol', effort: 'high',
  }))
  expect(appServer.writeConfigValue).not.toHaveBeenCalled()
  expect((screen.getByLabelText('模型') as HTMLSelectElement).value).toBe('gpt-6.2-sol')
})

it('persists the checkbox across remounts and resumes automatic selection when unchecked without rewriting defaults', async () => {
  saved.set(key, 'true')
  const first = render(<Host threadId="radar-preference-first" />)
  const checkbox = screen.getByRole('checkbox', { name: /覆盖 Radar 自动选择/ }) as HTMLInputElement
  await waitFor(() => expect(checkbox.checked).toBe(true))
  first.unmount()
  render(<Host threadId="radar-preference-next" />)
  const restored = screen.getByRole('checkbox', { name: /覆盖 Radar 自动选择/ }) as HTMLInputElement
  await waitFor(() => expect(restored.checked).toBe(true))
  await screen.findByTitle('覆盖 4/4 道题')
  expect(appServer.updateThreadSettings).not.toHaveBeenCalled()
  fireEvent.click(restored)
  await waitFor(() => expect(saved.get(key)).toBe('false'))
  await waitFor(() => expect(appServer.updateThreadSettings).toHaveBeenCalledWith({
    threadId: 'radar-preference-next', model: 'gpt-6.1-sol', effort: 'high',
  }))
  expect(appServer.writeConfigValue).not.toHaveBeenCalled()
  expect((screen.getByLabelText('模型') as HTMLSelectElement).value).toBe('gpt-6.2-sol')
})

it('keeps the prior preference and shows the error if saving the override fails', async () => {
  saved.set(key, 'true')
  vi.mocked(runtime.setAppState).mockRejectedValueOnce(new Error('disk full'))
  render(<Host threadId="radar-preference-write-failed" />)
  const checkbox = screen.getByRole('checkbox', { name: /覆盖 Radar 自动选择/ }) as HTMLInputElement
  await waitFor(() => expect(checkbox.checked).toBe(true))
  fireEvent.click(checkbox)
  await screen.findByText('disk full')
  expect(checkbox.checked).toBe(true)
  expect(saved.get(key)).toBe('true')
  expect(appServer.updateThreadSettings).not.toHaveBeenCalled()
})

it('does not allow automatic selection when the preference cannot be read', async () => {
  vi.mocked(runtime.getAppState).mockRejectedValueOnce(new Error('read failed'))
  const { result } = renderHook(() => useCodexCore())
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(result.current.overrideRadarModel).toBeNull()
  expect(result.current.error).toBe('read failed')
})

it('sends the compatible effort when switching away from a model with Persistent mode', async () => {
  const astra: CodexModel = {
    ...models[0], id: 'gpt-6.3-astra', model: 'gpt-6.3-astra', defaultReasoningEffort: 'low',
    supportedReasoningEfforts: [{ reasoningEffort: 'low', description: '' }, { reasoningEffort: 'persistent', description: '' }],
  }
  vi.mocked(appServer.listModels).mockResolvedValue({ data: [...models, astra], nextCursor: null })
  vi.mocked(appServer.readConfig).mockResolvedValue({
    config: { model: astra.model, model_reasoning_effort: 'persistent', approval_policy: 'never' },
  })
  const { result } = renderHook(() => useCodexCore())
  await waitFor(() => expect(result.current.defaults.effort).toBe('persistent'))
  await act(async () => {
    await result.current.updateThreadSettings('switch-effort', { model: 'gpt-6.2-sol' }, false)
  })
  expect(appServer.updateThreadSettings).toHaveBeenCalledWith({
    threadId: 'switch-effort', model: 'gpt-6.2-sol', effort: 'high',
  })
})

it('keeps a manual unsent selection local to its session without changing global defaults', async () => {
  const { result } = renderHook(() => useCodexCore())
  await waitFor(() => expect(result.current.loading).toBe(false))
  const defaults = result.current.defaults
  await act(async () => { await result.current.updateThreadSettings('a', { model: 'gpt-6.2-sol' }) })
  expect(result.current.settingsForThread('a').model).toBe('gpt-6.2-sol')
  expect(result.current.settingsForThread('b')).toEqual(defaults)
  expect(result.current.defaults).toEqual(defaults)
  expect(appServer.writeConfigValue).not.toHaveBeenCalled()
})
