// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RelayWorkflow } from './RelayWorkflow'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

const settings = {
  prompt: '调用 harness_session_spawn',
  defaultPrompt: '内置父会话指令',
  tools: [{
    type: 'function',
    name: 'harness_session_read_reference',
    description: 'Read a provided message reference.',
    inputSchema: { type: 'object', properties: { reference: { type: 'string' } } },
  }],
}

const dispatch = {
  prompt: { superbotPrefix: 'SuperBot 内置前缀', codexInstructions: 'Codex 内置指令', preferences: '' },
  defaults: { superbotPrefix: 'SuperBot 内置前缀', codexInstructions: 'Codex 内置指令', preferences: '' },
  preferencesHeading: '派发偏好：',
  codexHandoffPreview: '用户选择 Codex 接手。{{原任务}}',
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(invoke).mockResolvedValueOnce(settings).mockResolvedValueOnce(dispatch)
})
afterEach(cleanup)

it('shows the first-turn fields and host tools for the selected provider', async () => {
  render(<RelayWorkflow />)
  await screen.findByDisplayValue(settings.prompt)
  expect(invoke).toHaveBeenCalledWith('relay_parent_prompt_settings')
  expect(screen.getByText('{{Codex 原生基础指令}}')).toBeTruthy()
  expect(screen.getByText('developerInstructions')).toBeTruthy()
  expect(screen.getByText('dynamicTools')).toBeTruthy()
  expect(screen.queryByText(/会话历史/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Claude 父会话' })).toBeNull()
  const graph = within(screen.getByRole('region', { name: '路由流程' }))
  expect(graph.getByText('用户输入')).toBeTruthy()
  expect(graph.getAllByRole('button')).toHaveLength(5)
  expect(graph.getAllByText('父会话')).toHaveLength(1)
  expect(graph.getAllByText('子会话')).toHaveLength(1)
  expect(graph.getByText('默认 SuperBot，fallback Codex')).toBeTruthy()
  const firstRequest = graph.getByRole('button', { name: '查看父会话首轮请求' })
  expect(firstRequest.getAttribute('aria-pressed')).toBe('true')

  fireEvent.click(screen.getByRole('button', { name: '切换父会话预览到 Claude' }))
  expect(screen.queryByText('{{Codex 原生基础指令}}')).toBeNull()
  expect(screen.getByText('systemPrompt')).toBeTruthy()
  expect(firstRequest.getAttribute('aria-pressed')).toBe('true')
  expect(graph.getByRole('button', { name: '切换父会话预览到 Codex' })).toBeTruthy()
  expect(screen.getByText('role: user')).toBeTruthy()
  expect(screen.getByText('mcp__harness__harness_session_read_reference')).toBeTruthy()
  expect(screen.getByText('调用 mcp__harness__harness_session_spawn')).toBeTruthy()
})

it('saves the shared draft through IPC and can reset to the built-in prompt', async () => {
  render(<RelayWorkflow />)
  const field = await screen.findByDisplayValue(settings.prompt)
  const save = screen.getByRole('button', { name: '保存设置' })
  const draft = '实现任务优先开 Draft MR'
  fireEvent.change(field, { target: { value: draft } })
  fireEvent.click(screen.getByRole('button', { name: '切换父会话预览到 Claude' }))
  expect(screen.getByDisplayValue(draft)).toBe(field)
  vi.mocked(invoke).mockResolvedValueOnce({ ...settings, prompt: draft })
  fireEvent.click(save)
  await screen.findByText(/已保存/)
  expect(invoke).toHaveBeenLastCalledWith('relay_save_parent_prompt', { prompt: draft })

  fireEvent.click(screen.getByRole('button', { name: '恢复默认' }))
  expect(screen.getByDisplayValue(settings.defaultPrompt)).toBe(field)
  expect(invoke).toHaveBeenCalledTimes(3)
  vi.mocked(invoke).mockResolvedValueOnce({ ...settings, prompt: settings.defaultPrompt })
  fireEvent.click(save)
  await waitFor(() => expect(invoke).toHaveBeenLastCalledWith('relay_save_parent_prompt', { prompt: null }))
  await screen.findByText(/已保存/)
})

it('keeps the draft available for retry when saving fails', async () => {
  render(<RelayWorkflow />)
  const field = await screen.findByDisplayValue(settings.prompt)
  fireEvent.change(field, { target: { value: '新指令' } })
  vi.mocked(invoke).mockRejectedValueOnce('保存失败')
  fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
  expect((await screen.findByRole('alert')).textContent).toBe('保存失败')
  expect(screen.getByDisplayValue('新指令')).toBe(field)
})

it('previews and saves the same preference for SuperBot, Codex takeover and the parent', async () => {
  render(<RelayWorkflow />)
  fireEvent.click(screen.getByRole('button', { name: '查看 SuperBot 首次派发' }))
  const prefix = await screen.findByDisplayValue(dispatch.prompt.superbotPrefix)
  fireEvent.change(prefix, { target: { value: '我的首派前缀' } })
  fireEvent.change(screen.getByLabelText('派发偏好（父子会话共用）'), { target: { value: '优先开 Draft MR' } })
  expect(screen.getByText(/我的首派前缀.*优先开 Draft MR.*{{父会话生成的 task}}/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '查看 SuperBot 续派' }))
  expect(screen.getByRole('heading', { name: 'SuperBot 续派' })).toBeTruthy()
  expect(screen.getByText('{{父会话生成的 message}}')).toBeTruthy()
  expect(screen.queryByLabelText('SuperBot 固定前缀')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '切换子会话预览到 本机 Codex' }))
  expect(screen.getByRole('heading', { name: '本机 Codex 续派' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '查看 本机 Codex 接手' }))
  expect(screen.getByDisplayValue('优先开 Draft MR')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Codex 子会话固定指令'), { target: { value: '我的接手指令' } })
  expect(screen.getByText(/我的接手指令.*优先开 Draft MR.*用户选择 Codex 接手/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '查看 本机 Codex 续派' }))
  expect(screen.getByText('{{父会话生成的 message}}')).toBeTruthy()
  expect(screen.queryByText(/我的接手指令/)).toBeNull()
  const saved = { superbotPrefix: '我的首派前缀', codexInstructions: '我的接手指令', preferences: '优先开 Draft MR' }
  vi.mocked(invoke).mockResolvedValueOnce({ ...dispatch, prompt: saved })
  fireEvent.click(screen.getByRole('button', { name: '保存派发设置' }))
  await screen.findByText(/已保存/)
  expect(invoke).toHaveBeenLastCalledWith('relay_save_dispatch_prompt', { prompt: saved })
  fireEvent.click(screen.getByRole('button', { name: '查看父会话首轮请求' }))
  expect(screen.getByText(/调用 harness_session_spawn.*优先开 Draft MR/)).toBeTruthy()
})
