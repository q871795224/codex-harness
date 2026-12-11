// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(invoke).mockResolvedValueOnce(settings)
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
  const codexEdge = screen.getByRole('button', { name: '发往 Codex 父会话的首轮请求' })
  expect(codexEdge.getAttribute('aria-pressed')).toBe('true')

  fireEvent.click(screen.getByRole('button', { name: '发往 Claude 父会话的首轮请求' }))
  expect(screen.queryByText('{{Codex 原生基础指令}}')).toBeNull()
  expect(screen.getByText('systemPrompt')).toBeTruthy()
  expect(codexEdge.getAttribute('aria-pressed')).toBe('false')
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
  fireEvent.click(screen.getByRole('button', { name: '发往 Claude 父会话的首轮请求' }))
  expect(screen.getByDisplayValue(draft)).toBe(field)
  vi.mocked(invoke).mockResolvedValueOnce({ ...settings, prompt: draft })
  fireEvent.click(save)
  await screen.findByText(/已保存/)
  expect(invoke).toHaveBeenLastCalledWith('relay_save_parent_prompt', { prompt: draft })

  fireEvent.click(screen.getByRole('button', { name: '恢复默认' }))
  expect(screen.getByDisplayValue(settings.defaultPrompt)).toBe(field)
  expect(invoke).toHaveBeenCalledTimes(2)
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
