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
  callbackPreview: {
    single: 'Harness 路由回调：以下子会话完成了你派出的任务。\n\n## 子会话「{{子会话标题}}」\nthreadId: {{子会话 ID}}\n状态：已完成\n{{子会话最终回复}}',
    batch: 'Harness 路由回调：以下子会话完成了你派出的任务。\n\n## 子会话「{{子会话标题}}」\nthreadId: {{子会话 ID}}\n状态：已完成\n{{子会话最终回复}}\n\n## 子会话「{{另一个子会话标题}}」\nthreadId: {{另一个子会话 ID}}\n状态：已完成\n{{另一个子会话最终回复}}',
    replyLimitChars: 4000,
  },
}

// jsdom has no layout engine. Supply the measurements React Flow needs to mount its edges.
class ResizeObserverMock {
  private pending = new Map<Element, ReturnType<typeof setTimeout>>()

  constructor(private readonly callback: ResizeObserverCallback) {}

  observe(target: Element) {
    this.unobserve(target)
    this.pending.set(target, setTimeout(() => {
      this.pending.delete(target)
      this.callback([{ target } as ResizeObserverEntry], this)
    }, 0))
  }

  unobserve(target: Element) {
    clearTimeout(this.pending.get(target))
    this.pending.delete(target)
  }

  disconnect() {
    for (const target of this.pending.keys()) this.unobserve(target)
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('ResizeObserver', ResizeObserverMock)
  vi.stubGlobal('DOMMatrixReadOnly', class { readonly m22 = 1 })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(186)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(56)
  vi.mocked(invoke).mockResolvedValueOnce(settings).mockResolvedValueOnce(dispatch)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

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
  await waitFor(() => expect(graph.getAllByRole('button')).toHaveLength(6))
  expect(graph.getAllByText('父会话')).toHaveLength(1)
  expect(graph.getAllByText('子会话')).toHaveLength(1)
  const note = graph.getByText('默认 SuperBot，可选 Codex')
  expect(note.closest('.relay-graph-card')).toBeNull()
  const firstRequest = graph.getByRole('button', { name: '查看父会话首轮请求' })
  expect(firstRequest.getAttribute('aria-pressed')).toBe('true')

  fireEvent.click(await screen.findByRole('button', { name: '切换父会话预览到 Claude' }))
  expect(screen.queryByText('{{Codex 原生基础指令}}')).toBeNull()
  expect(screen.getByText('systemPrompt')).toBeTruthy()
  expect(firstRequest.getAttribute('aria-pressed')).toBe('true')
  expect(await graph.findByRole('button', { name: '切换父会话预览到 Codex' })).toBeTruthy()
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
  fireEvent.click(await screen.findByRole('button', { name: '切换父会话预览到 Claude' }))
  expect(screen.getByDisplayValue(draft)).toBe(field)
  vi.mocked(invoke).mockResolvedValueOnce({ ...settings, prompt: draft })
  fireEvent.click(save)
  await screen.findByText(/已保存/)
  expect(invoke).toHaveBeenLastCalledWith('relay_save_parent_prompt', { prompt: draft })

  fireEvent.click(await screen.findByRole('button', { name: '恢复默认' }))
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
  fireEvent.click(await screen.findByRole('button', { name: '保存设置' }))
  expect((await screen.findByRole('alert')).textContent).toBe('保存失败')
  expect(screen.getByDisplayValue('新指令')).toBe(field)
})

it('previews and saves the same preference for SuperBot, Codex takeover and the parent', async () => {
  render(<RelayWorkflow />)
  const superbotEdge = await screen.findByTestId('rf__edge-first')
  const hitArea = superbotEdge.querySelector('.react-flow__edge-interaction')
  if (!hitArea) throw new Error('SuperBot first-dispatch edge has no click target')
  fireEvent.click(hitArea)
  const prefix = await screen.findByDisplayValue(dispatch.prompt.superbotPrefix)
  fireEvent.change(prefix, { target: { value: '我的首派前缀' } })
  fireEvent.change(screen.getByLabelText('派发偏好（父子会话共用）'), { target: { value: '优先开 Draft MR' } })
  expect(screen.getByText(/我的首派前缀.*优先开 Draft MR.*{{父会话生成的 task}}/)).toBeTruthy()
  fireEvent.click(await screen.findByRole('button', { name: '查看 SuperBot 续派' }))
  expect(screen.getByRole('heading', { name: 'SuperBot 续派' })).toBeTruthy()
  expect(screen.getByText('{{父会话生成的 message}}')).toBeTruthy()
  expect(screen.queryByLabelText('SuperBot 固定前缀')).toBeNull()
  fireEvent.click(await screen.findByRole('button', { name: '切换子会话预览到 本机 Codex' }))
  expect(screen.getByRole('heading', { name: '本机 Codex 续派' })).toBeTruthy()
  fireEvent.click(await screen.findByRole('button', { name: '查看 本机 Codex 首次派发' }))
  expect(screen.getByDisplayValue('优先开 Draft MR')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Codex 子会话固定指令'), { target: { value: '我的接手指令' } })
  expect(screen.getByText(/我的接手指令.*优先开 Draft MR.*用户选择 Codex 接手/)).toBeTruthy()
  fireEvent.click(await screen.findByRole('button', { name: '查看 本机 Codex 续派' }))
  expect(screen.getByText('{{父会话生成的 message}}')).toBeTruthy()
  expect(screen.queryByText(/我的接手指令/)).toBeNull()
  const saved = { superbotPrefix: '我的首派前缀', codexInstructions: '我的接手指令', preferences: '优先开 Draft MR' }
  vi.mocked(invoke).mockResolvedValueOnce({ ...dispatch, prompt: saved })
  fireEvent.click(await screen.findByRole('button', { name: '保存派发设置' }))
  await screen.findByText(/已保存/)
  expect(invoke).toHaveBeenLastCalledWith('relay_save_dispatch_prompt', { prompt: saved })
  fireEvent.click(await screen.findByRole('button', { name: '查看父会话首轮请求' }))
  expect(screen.getByText(/调用 harness_session_spawn.*优先开 Draft MR/)).toBeTruthy()
})

it('shows the callback assembly without editing or re-running it', async () => {
  render(<RelayWorkflow />)
  const edge = await screen.findByTestId('rf__edge-callback')
  const hitArea = edge.querySelector('.react-flow__edge-interaction')
  if (!hitArea) throw new Error('Callback edge has no click target')
  fireEvent.click(hitArea)

  const message = await screen.findByRole('region', { name: '回调消息预览' })
  expect(message.querySelector('pre')?.textContent).toBe(dispatch.callbackPreview.single)
  expect(screen.getByText(/Decision 2B/)).toBeTruthy()
  expect(screen.getByText(/4,000 个字符.*harness_session_read/)).toBeTruthy()
  expect(within(message).getByText('turn/start.input')).toBeTruthy()
  expect(screen.getByText('同一轮派出多个子会话').nextElementSibling?.textContent).toBe(dispatch.callbackPreview.batch)
  expect(screen.queryByRole('textbox')).toBeNull()

  fireEvent.click(await screen.findByRole('button', { name: '切换子会话预览到 本机 Codex' }))
  expect(screen.getByText(/本机 Codex 的派发轮次结束后/)).toBeTruthy()
  fireEvent.click(await screen.findByRole('button', { name: '切换父会话预览到 Claude' }))
  expect(within(message).getByText('role: user')).toBeTruthy()
  expect(message.querySelector('pre')?.textContent).toBe(dispatch.callbackPreview.single)
  expect(invoke).toHaveBeenCalledTimes(2)
})
