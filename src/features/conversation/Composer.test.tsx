// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { runtime } from '../../core/runtime/bridge'
import { Composer, type ComposerDraft } from './Composer'
import { expandCollapsedPastes, insertCollapsedPaste } from './composerInput'

afterEach(cleanup)
const props = {
  disabled: false, working: false, foreignActive: false, busy: false, contextUsage: null,
  workspaceRoot: null, sendShortcut: 'enter' as const, focusRequest: 0, models: [],
  settings: { model: 'test', effort: 'high', serviceTier: null, approvalPolicy: 'never' as const, approvalsReviewer: 'user' as const, sandboxMode: 'danger-full-access' as const },
  rawMode: false, followUpMode: 'queue' as const, onSettingsChange: vi.fn(), onFollowUpModeChange: vi.fn(), onSend: vi.fn(), onCommand: vi.fn(), onStop: vi.fn(),
}

it('shows Persistent directly after Max and keeps the Ultra shortcut in sync with the effort selector', () => {
  const model = {
    id: 'test', model: 'test', displayName: 'Test', description: '', hidden: false,
    isDefault: true, defaultReasoningEffort: 'medium', inputModalities: ['text'],
    supportedReasoningEfforts: ['medium', 'high', 'max', 'ultra', 'persistent'].map(reasoningEffort => ({ reasoningEffort, description: '' })),
    serviceTiers: [{ id: 'fast', name: 'Fast', description: '1.5x speed, increased usage' }],
  }
  const change = vi.fn()
  function ControlledComposer() {
    const [settings, setSettings] = useState(props.settings as Parameters<typeof Composer>[0]['settings'])
    return <Composer {...props} models={[model]} settings={settings} onSettingsChange={(patch) => {
      change(patch)
      setSettings(current => ({ ...current, ...patch }))
    }} />
  }
  render(<ControlledComposer />)
  const effort = screen.getByRole<HTMLSelectElement>('combobox', { name: '推理强度' })
  const ultra = screen.getByRole('button', { name: '切换 Ultra（主动委派）' })
  for (const name of ['切换 Ultra（主动委派）', '切换 Fast 模式', '切换 YOLO 模式']) {
    const button = screen.getByRole('button', { name })
    expect(button.classList.contains('composer-icon-button')).toBe(true)
    expect(button.getAttribute('data-tip')).toBeTruthy()
    expect(button.hasAttribute('title')).toBe(false)
  }
  expect([...effort.options].map(option => option.value)).toEqual(['medium', 'high', 'max', 'persistent', 'ultra'])
  expect(screen.queryByRole('button', { name: /切换 Persistent/ })).toBeNull()
  fireEvent.change(effort, { target: { value: 'persistent' } })
  expect(change).toHaveBeenLastCalledWith({ effort: 'persistent' })
  expect(effort.value).toBe('persistent')
  expect(effort.closest('.composer-effort')?.getAttribute('data-effort')).toBe('persistent')
  expect(effort.disabled).toBe(false)
  fireEvent.click(ultra)
  expect(change).toHaveBeenLastCalledWith({ effort: 'ultra' })
  expect(ultra.getAttribute('aria-pressed')).toBe('true')
  expect(effort.value).toBe('ultra')
  fireEvent.click(ultra)
  expect(change).toHaveBeenLastCalledWith({ effort: 'high' })
  expect(ultra.getAttribute('aria-pressed')).toBe('false')
  fireEvent.click(ultra)
  fireEvent.change(effort, { target: { value: 'persistent' } })
  expect(change).toHaveBeenLastCalledWith({ effort: 'persistent' })
  expect(ultra.getAttribute('aria-pressed')).toBe('false')
  fireEvent.change(effort, { target: { value: 'medium' } })
  expect(change).toHaveBeenLastCalledWith({ effort: 'medium' })
  expect(effort.closest('.composer-effort')?.getAttribute('data-effort')).toBe('medium')
})

it('shows only the reasoning mode offered by the current model', () => {
  const sol = {
    id: 'sol', model: 'sol', displayName: 'Sol', description: '', hidden: false, isDefault: true,
    defaultReasoningEffort: 'medium', inputModalities: ['text'],
    supportedReasoningEfforts: ['medium', 'ultra'].map(reasoningEffort => ({ reasoningEffort, description: '' })),
  }
  const { rerender } = render(<Composer {...props} models={[sol]} settings={{ ...props.settings, model: 'sol', effort: 'ultra' }} />)
  expect(screen.queryByRole('option', { name: 'persistent' })).toBeNull()
  const ultra = screen.getByRole('button', { name: '切换 Ultra（主动委派）' })
  expect(ultra.getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(ultra)
  expect(props.onSettingsChange).toHaveBeenLastCalledWith({ effort: 'medium' })
  rerender(<Composer {...props} models={[]} />)
  expect(screen.queryByRole('button', { name: '切换 Ultra（主动委派）' })).toBeNull()
})

it('does not restore a draft echoed by the parent after removing the project card', () => {
  const saved = insertCollapsedPaste('\n未发送草稿', 0, 0, '项目背景', [], '[项目: 项目 (seq 1)]', {
    kind: 'project-doc', projectId: 'one',
  })
  const draftChanged = vi.fn()
  function ControlledComposer() {
    const [draft, setDraft] = useState<ComposerDraft>({ text: saved.text, collapsedPastes: saved.pastes, attachments: [] })
    return <Composer {...props} initialDraft={draft} onDraftChange={(next) => {
      draftChanged(next)
      setDraft(next)
    }} />
  }

  render(<ControlledComposer />)
  expect((screen.getByPlaceholderText('给 Codex 发送消息') as HTMLTextAreaElement).value).toBe('\n未发送草稿')
  expect(draftChanged).toHaveBeenLastCalledWith({ text: '\n未发送草稿', collapsedPastes: [], attachments: [] })
})

it('keeps an actionable stop button for a working Claude session', () => {
  const onStop = vi.fn()
  const { rerender } = render(<Composer {...props} provider="claude" working onStop={onStop} />)
  const stop = screen.getByRole('button', { name: '停止当前回合' }) as HTMLButtonElement
  expect(stop.disabled).toBe(false)
  fireEvent.click(stop)
  expect(onStop).toHaveBeenCalledTimes(1)
  rerender(<Composer {...props} provider="claude" working={false} onStop={onStop} />)
  expect(screen.queryByRole('button', { name: '停止当前回合' })).toBeNull()
})

it('shows pinned Claude IDs and unset effort without substituting the first catalog entry', () => {
  const model = { value: 'fable', resolvedModel: 'claude-fable-5-2[1M]', displayName: 'Opus 5.5 (AIS)', description: '',
    supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'], supportsAdaptiveThinking: true, supportsFastMode: false, supportsAutoMode: false }
  const settings = { model: 'claude-fable-5-2[1M]', modelOption: 'fable', modelDisplayName: 'Opus 5.5 (AIS)', effort: null, permissionMode: 'bypassPermissions' as const }
  const onChange = vi.fn()
  const { rerender } = render(<Composer {...props} provider="claude" claudeModels={[model]} claudeSettings={settings} onClaudeSettingsChange={onChange} />)
  expect((screen.getByLabelText('Claude 模型') as HTMLSelectElement).value).toBe('fable')
  expect((screen.getByLabelText('Claude 推理强度') as HTMLSelectElement).value).toBe('')
  expect(onChange).not.toHaveBeenCalled()
  rerender(<Composer {...props} provider="claude" claudeModels={[]} claudeSettings={settings} onClaudeSettingsChange={onChange} />)
  expect((screen.getByLabelText('Claude 模型') as HTMLSelectElement).value).toBe('claude-fable-5-2[1M]')
  expect((screen.getByLabelText('Claude 模型') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Opus 5.5 (AIS)')
  expect(screen.queryByText('claude-fable-5-2[1M]')).toBeNull()
  rerender(<Composer {...props} provider="claude" claudeModels={[{ ...model, resolvedModel: 'different-request-id', displayName: 'Kimi' }]} claudeSettings={settings} onClaudeSettingsChange={onChange} />)
  expect((screen.getByLabelText('Claude 模型') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Opus 5.5 (AIS)')
  expect(onChange).not.toHaveBeenCalled()
  rerender(<Composer {...props} provider="claude" claudeModels={[model]} claudeSettings={{ ...settings, model: null }} onClaudeSettingsChange={onChange} />)
  expect((screen.getByLabelText('Claude 模型') as HTMLSelectElement).value).toBe('')
  fireEvent.change(screen.getByLabelText('Claude 模型'), { target: { value: 'fable' } })
  expect(onChange).toHaveBeenLastCalledWith({ model: 'fable', effort: null })
})

it('preserves the selected Claude option when multiple display names share a request ID', () => {
  const shared = { resolvedModel: 'shared-request-id', description: '', supportsEffort: false, supportedEffortLevels: [],
    supportsAdaptiveThinking: false, supportsFastMode: false, supportsAutoMode: false }
  render(<Composer {...props} provider="claude" claudeModels={[
    { ...shared, value: 'default', displayName: 'Default' }, { ...shared, value: 'opus', displayName: 'Kimi' },
  ]} claudeSettings={{ model: 'shared-request-id', modelOption: 'opus', modelDisplayName: 'Kimi', effort: null, permissionMode: 'bypassPermissions' }} />)
  const select = screen.getByLabelText('Claude 模型') as HTMLSelectElement
  expect(select.value).toBe('opus')
  expect(select.selectedOptions[0].textContent).toBe('Kimi')
})

it('offers explicit takeover only when provided and disables it during transfer', () => {
  const onTakeOver = vi.fn()
  const { rerender } = render(<Composer {...props} disabled foreignActive working onTakeOver={onTakeOver} />)
  fireEvent.click(screen.getByRole('button', { name: '接管会话' }))
  expect(onTakeOver).toHaveBeenCalledOnce()
  expect((screen.getByRole('button', { name: '停止当前回合' }) as HTMLButtonElement).disabled).toBe(true)
  rerender(<Composer {...props} foreignActive working onTakeOver={onTakeOver} takingOver />)
  expect((screen.getByRole('button', { name: '接管中…' }) as HTMLButtonElement).disabled).toBe(true)
  rerender(<Composer {...props} foreignActive working />)
  expect(screen.queryByRole('button', { name: '接管会话' })).toBeNull()
})
it('highlights the project label, separates the prompt and positions the caret without duplicating newlines on refresh', () => {
  let draft: ComposerDraft | undefined
  const card = { projectId: 'one', name: '项目', seq: 1, content: '背景正文' }
  const onDraftChange = (next: ComposerDraft) => { draft = next }
  const dismissed = vi.fn()
  const { rerender, container } = render(<Composer {...props} projectCard={card} initialDraft={{ text: '我的问题', collapsedPastes: [], attachments: [] }} onDraftChange={onDraftChange} onProjectCardDismissed={dismissed} />)
  const input = screen.getByPlaceholderText('给 Codex 发送消息') as HTMLTextAreaElement
  expect(input.value).toBe('[项目: 项目 (seq 1)]\n我的问题')
  expect(input.selectionStart).toBe(input.value.indexOf('\n') + 1)
  expect(container.querySelector('.composer-project-label')?.textContent).toBe('[项目: 项目 (seq 1)]')
  expect(expandCollapsedPastes(draft!.text, draft!.collapsedPastes)).toBe('背景正文\n我的问题')
  rerender(<Composer {...props} projectCard={{ ...card, seq: 2 }} onDraftChange={onDraftChange} onProjectCardDismissed={dismissed} />)
  expect(input.value).toBe('[项目: 项目 (seq 2)]\n我的问题')
  expect(dismissed).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: '我的问题' } })
  expect(dismissed).toHaveBeenCalled()
})

it('consumes the sent project card without dismissing its binding while the pending spec remains', async () => {
  const dismissed = vi.fn()
  let finish!: () => void
  const onSend = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
  render(<Composer {...props} projectCard={{ projectId: 'one', name: '项目', seq: 1, content: '背景正文' }} onSend={onSend} onProjectCardDismissed={dismissed} />)
  const input = screen.getByPlaceholderText('给 Codex 发送消息') as HTMLTextAreaElement
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onSend).toHaveBeenCalledTimes(1)
  expect(input.value).toContain('[项目:')
  expect(input.disabled).toBe(true)
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onSend).toHaveBeenCalledTimes(1)
  await act(async () => { finish() })
  expect(input.value).toBe('')
  expect(dismissed).not.toHaveBeenCalled()
})

it('keeps the project draft and binding when sending fails', async () => {
  const dismissed = vi.fn()
  render(<Composer {...props} projectCard={{ projectId: 'one', name: '项目', seq: 1, content: '背景正文' }} onSend={vi.fn().mockRejectedValue(new Error('send failed'))} onProjectCardDismissed={dismissed} />)
  const input = screen.getByPlaceholderText('给 Codex 发送消息') as HTMLTextAreaElement
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
  expect(input.value).toContain('[项目:')
  expect(dismissed).not.toHaveBeenCalled()
})

it('does not dismiss on programmatic removal, but does dismiss when pasting over the card', () => {
  const dismissed = vi.fn()
  const card = { projectId: 'one', name: '项目', seq: 1, content: '背景正文' }
  const { rerender } = render(<Composer {...props} projectCard={card} onProjectCardDismissed={dismissed} />)
  rerender(<Composer {...props} projectCard={null} onProjectCardDismissed={dismissed} />)
  expect(dismissed).not.toHaveBeenCalled()
  rerender(<Composer {...props} projectCard={card} onProjectCardDismissed={dismissed} />)
  const input = screen.getByPlaceholderText('给 Codex 发送消息') as HTMLTextAreaElement
  input.setSelectionRange(0, input.value.length)
  fireEvent.paste(input, { clipboardData: { types: ['text/plain'], getData: () => 'replacement\n'.repeat(200) } })
  expect(dismissed).toHaveBeenCalledTimes(1)
})

it('tracks only picker-selected files through the draft, highlight and send paths', async () => {
  const { appServer } = await import('../../core/runtime/appServerClient')
  const search = vi.spyOn(appServer, 'fuzzyFileSearch').mockResolvedValue({ files: [{ root: '/repo', path: 'dir/文件.txt', file_name: '文件.txt', match_type: 'file' }] })
  const onSend = vi.fn().mockResolvedValue(undefined)
  let draft: ComposerDraft | undefined
  const { container } = render(<Composer {...props} workspaceRoot="/repo" onSend={onSend} onDraftChange={(value) => { draft = value }} />)
  const input = screen.getByPlaceholderText('给 Codex 发送消息') as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: '手写 dir/文件.txt @文件', selectionStart: 17 } })
  const option = await screen.findByRole('option', { name: /文件.txt/ })
  await act(async () => { fireEvent.click(option) })
  expect(input.value).toBe('手写 dir/文件.txt [文件.txt] ')
  expect(container.querySelectorAll('.composer-reference-label')).toHaveLength(1)
  expect(draft?.collapsedPastes[0].reference?.path).toBe('/repo/dir/文件.txt')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送消息' })) })
  expect(onSend.mock.calls[0][0]).toEqual([{ type: 'text', text: '手写 dir/文件.txt dir/文件.txt', text_elements: [] }])
  expect(onSend.mock.calls[0][2]).toEqual([{ kind: 'file', start: 14, end: 24, path: '/repo/dir/文件.txt' }])
  search.mockRestore()
})

it('removing a selected Skill leaves a manually typed marker plain and sends no skill attachment', async () => {
  const onSend = vi.fn().mockResolvedValue(undefined)
  const selected = { start: 0, end: 5, label: '$demo', content: '$demo', reference: { kind: 'skill' as const, name: 'demo', path: '/skill/SKILL.md' } }
  render(<Composer {...props} onSend={onSend} initialDraft={{ text: '$demo manual $demo', collapsedPastes: [selected], attachments: [{ kind: 'skill', name: 'demo', path: '/skill/SKILL.md' }] }} />)
  const input = screen.getByPlaceholderText('给 Codex 发送消息')
  fireEvent.change(input, { target: { value: 'manual $demo' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送消息' })) })
  expect(onSend.mock.calls[0][0]).toEqual([{ type: 'text', text: 'manual $demo', text_elements: [] }])
})

it('colors selected local commands and pasted blocks while keeping local command execution', async () => {
  const onCommand = vi.fn()
  const onSend = vi.fn()
  const { container } = render(<Composer {...props} onCommand={onCommand} onSend={onSend} />)
  const input = screen.getByPlaceholderText('给 Codex 发送消息') as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: '/raw', selectionStart: 4 } })
  fireEvent.click(screen.getByRole('option', { name: /raw/ }))
  expect(container.querySelector('.composer-reference-label')?.textContent).toBe('/raw')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送消息' })) })
  expect(onCommand).toHaveBeenCalledWith({ name: 'raw' })
  expect(onSend).not.toHaveBeenCalled()
  fireEvent.paste(input, { clipboardData: { types: ['text/plain'], getData: () => 'long paste\n'.repeat(200) } })
  expect(container.querySelector('.composer-reference-label')?.textContent).toContain('[Pasted Content')
})

it('deletes the selected occurrence atomically when two files have identical names', () => {
  let draft: ComposerDraft | undefined
  const makeFile = (start: number, path: string) => ({ start, end: start + 6, label: '[a.ts]', content: path, reference: { kind: 'file' as const, name: 'a.ts', path } })
  render(<Composer {...props} initialDraft={{ text: '[a.ts] [a.ts]', attachments: [], collapsedPastes: [makeFile(0, '/first/a.ts'), makeFile(7, '/second/a.ts')] }} onDraftChange={(value) => { draft = value }} />)
  const input = screen.getByPlaceholderText('给 Codex 发送消息') as HTMLTextAreaElement
  input.setSelectionRange(6, 6)
  fireEvent.keyDown(input, { key: 'Backspace' })
  expect(input.value).toBe(' [a.ts]')
  expect(draft?.collapsedPastes).toHaveLength(1)
  expect(draft?.collapsedPastes[0].reference?.path).toBe('/second/a.ts')
  expect(expandCollapsedPastes(draft!.text, draft!.collapsedPastes)).toBe(' /second/a.ts')
})

it('replaces the selected command label when completing an argument without overlapping tags', () => {
  let draft: ComposerDraft | undefined
  const { container } = render(<Composer {...props} onDraftChange={(value) => { draft = value }} />)
  const input = screen.getByPlaceholderText('给 Codex 发送消息') as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: '/permissions', selectionStart: 12 } })
  fireEvent.click(screen.getByRole('option', { name: /permissions/ }))
  fireEvent.click(screen.getByRole('option', { name: /Never.*审批策略/ }))
  expect(input.value).toBe('/permissions never ')
  expect(draft?.collapsedPastes).toHaveLength(1)
  expect(container.querySelector('.composer-reference-label')?.textContent).toBe('/permissions never')
})

it.each(['codex', 'claude'] as const)('sends full project context to %s and a separate task-only title source', async (provider) => {
  const onSend = vi.fn().mockResolvedValue(undefined)
  const background = '长项目背景'.repeat(2000)
  render(<Composer {...props} provider={provider} projectCard={{ projectId: 'one', name: '项目', seq: 1, content: background }}
    initialDraft={{ text: '排查 batch 报错', collapsedPastes: [], attachments: [] }} onSend={onSend} />)
  const input = screen.getByPlaceholderText(provider === 'codex' ? '给 Codex 发送消息' : '给 Claude 发送消息')
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
  expect(onSend).toHaveBeenCalledTimes(1)
  const [messages, , , titleSource] = onSend.mock.calls[0]
  expect(messages.find((item: { type: string }) => item.type === 'text').text).toBe(`${background}\n排查 batch 报错`)
  expect(titleSource).toBe('排查 batch 报错')
})

it('clears a composer remounted during send when the accepted snapshot has equivalent content', async () => {
  const draft: ComposerDraft = { text: '发送后不应残留', attachments: [], collapsedPastes: [] }
  let finish!: () => void
  const onSend = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
  const original = render(<Composer {...props} initialDraft={draft} onSend={onSend} />)
  fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
  original.unmount()
  // Switching away and back mounts a fresh composer before the original send settles.
  const { rerender } = render(<Composer {...props} initialDraft={draft} onSend={onSend} />)
  const input = screen.getByPlaceholderText('给 Codex 发送消息') as HTMLTextAreaElement
  const consumed = structuredClone(draft)
  rerender(<Composer {...props} initialDraft={{ text: '', attachments: [], collapsedPastes: [] }} consumedDraft={consumed} onSend={onSend} />)
  expect(input.value).toBe('')
  fireEvent.change(input, { target: { value: '下一条未发送的草稿' } })
  await act(async () => { finish() })
  expect(input.value).toBe('下一条未发送的草稿')
})
it('preserves newer edits when an older send is consumed and when the composer is reopened', () => {
  const sent: ComposerDraft = { text: '上一条', attachments: [], collapsedPastes: [] }
  const newer = { ...sent, text: '新的草稿' }
  const { rerender, unmount } = render(<Composer {...props} initialDraft={newer} />)
  rerender(<Composer {...props} initialDraft={newer} consumedDraft={sent} />)
  expect((screen.getByPlaceholderText('给 Codex 发送消息') as HTMLTextAreaElement).value).toBe('新的草稿')
  unmount()
  // A later, intentionally identical draft is still unsent and must survive mounting.
  render(<Composer {...props} initialDraft={sent} consumedDraft={sent} />)
  expect((screen.getByPlaceholderText('给 Codex 发送消息') as HTMLTextAreaElement).value).toBe('上一条')
})

it('consumes the user text when project locking removes its background card during send', async () => {
  let finish!: () => void
  const onSend = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  const initialDraft = { text: '实际任务', collapsedPastes: [], attachments: [] }
  const { rerender } = render(<Composer {...props} initialDraft={initialDraft} projectCard={{ projectId: 'one', name: '项目', seq: 1, content: '项目背景' }} onSend={onSend} />)
  fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
  rerender(<Composer {...props} projectCard={null} onSend={onSend} />)
  await act(async () => { finish() })
  expect((screen.getByPlaceholderText('给 Codex 发送消息') as HTMLTextAreaElement).value).toBe('')
})

it('shows a native binding notice without a document version and sends it with only the user task as title source', async () => {
  const onSend=vi.fn().mockResolvedValue(undefined)
  const notice='当前会话已加入项目「项目」。继续前请调用 harness_project_read 读取最新项目文档。'
  const {rerender}=render(<Composer {...props} projectCard={{projectId:'one',name:'项目',seq:null,content:notice}}
    initialDraft={{text:'继续排查',collapsedPastes:[],attachments:[]}} onSend={onSend}/>)
  const input=screen.getByPlaceholderText('给 Codex 发送消息') as HTMLTextAreaElement
  expect(input.value).toContain('[项目: 项目]')
  expect(input.value).not.toContain('seq')
  await act(async () => {fireEvent.keyDown(input,{key:'Enter'})})
  expect(onSend).toHaveBeenCalledTimes(1)
  const [messages,,,titleSource]=onSend.mock.calls[0]
  expect(messages.find((item:{type:string})=>item.type==='text').text).toBe(`${notice}\n继续排查`)
  expect(titleSource).toBe('继续排查')
  rerender(<Composer {...props} projectCard={null} onSend={onSend}/>)
  expect(input.value).toBe('')
})

it('projects an async result into a mounted empty input without sending or replacing newer user edits', () => {
  const onSend = vi.fn()
  const { rerender } = render(<Composer {...props} onSend={onSend} />)
  const input = screen.getByPlaceholderText('给 Codex 发送消息') as HTMLTextAreaElement
  const result = { text: 'CI 已结束，任务 ID：ci', collapsedPastes: [], attachments: [] }
  rerender(<Composer {...props} onSend={onSend} initialDraft={result} />)
  expect(input.value).toBe(result.text)
  expect(onSend).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: '用户正在输入' } })
  rerender(<Composer {...props} onSend={onSend} initialDraft={{ ...result, text: '迟到的结果' }} />)
  expect(input.value).toBe('用户正在输入')
  expect(onSend).not.toHaveBeenCalled()
})

it.each([1, 5, 10] as const)('offers %s-minute delayed sending with expanded text, images and the chosen follow-up mode', minutes => {
  const onScheduleSend = vi.fn()
  const onSend = vi.fn()
  render(<Composer {...props} working onSend={onSend} onScheduleSend={onScheduleSend}
    followUpMode="interject" initialDraft={{ text: '[长文本]', collapsedPastes: [{ start: 0, end: 5, label: '[长文本]', content: '展开的消息' }], attachments: [{ kind: 'image', name: 'test.png', path: '/tmp/test.png' }] }} />)
  fireEvent.contextMenu(screen.getByRole('button', { name: '插话' }))
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['1 分钟后发送', '5 分钟后发送', '10 分钟后发送'])
  fireEvent.click(screen.getByRole('menuitem', { name: `${minutes} 分钟后发送` }))
  expect(onScheduleSend).toHaveBeenCalledExactlyOnceWith(minutes, [
    { type: 'localImage', path: '/tmp/test.png' },
    { type: 'text', text: '[Image #1] 展开的消息', text_elements: [{ byteRange: { start: 0, end: 10 }, placeholder: '[Image #1]' }] },
  ], 'interject', [{ kind: 'image', start: 0, end: 10, path: '/tmp/test.png' }, { kind: 'paste', start: 11, end: 16 }], '展开的消息')
  expect(onSend).not.toHaveBeenCalled()
  expect(screen.queryByRole('menu')).toBeNull()
})

it('supports keyboard navigation, Escape and clicking outside the delayed-send menu', () => {
  render(<Composer {...props} initialDraft={{ text: 'test', attachments: [], collapsedPastes: [] }} onScheduleSend={vi.fn()} />)
  const button = screen.getByRole('button', { name: '发送消息' })
  fireEvent.keyDown(button, { key: 'F10', shiftKey: true })
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: '1 分钟后发送' }))
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: '5 分钟后发送' }))
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(button)
  fireEvent.contextMenu(button)
  fireEvent.mouseDown(document.body)
  expect(screen.queryByRole('menu')).toBeNull()
})

it.each([
  { text: '', working: false, busy: false, disabled: false },
  { text: '', working: true, busy: false, disabled: false },
  { text: '/new', working: false, busy: false, disabled: false },
  { text: 'test', working: false, busy: true, disabled: false },
  { text: 'test', working: false, busy: false, disabled: true },
])('does not schedule empty drafts, stop actions, local commands or unavailable input: %j', options => {
  const { container } = render(<Composer {...props} {...options} onScheduleSend={vi.fn()} initialDraft={{ text: options.text, attachments: [], collapsedPastes: [] }} />)
  fireEvent.contextMenu(container.querySelector('.send-button')!)
  expect(screen.queryByRole('menu')).toBeNull()
})

it('shows the countdown, freezes the pending draft, and allows cancellation before sending', () => {
  vi.useFakeTimers()
  try {
    const onCancelDelayedSend = vi.fn()
    const initialDraft = { text: 'test', attachments: [], collapsedPastes: [] }
    const delayedSend = { dueAt: Date.now() + 60_000, sending: false, message: { input: [], mode: 'queue' as const, draft: initialDraft } }
    const { rerender } = render(<Composer {...props} initialDraft={initialDraft} delayedSend={delayedSend} onCancelDelayedSend={onCancelDelayedSend} />)
    expect(screen.getByRole('status').textContent).toBe('1:00 后发送')
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true)
    act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.getByRole('status').textContent).toBe('0:59 后发送')
    fireEvent.click(screen.getByRole('button', { name: '取消延迟发送' }))
    expect(onCancelDelayedSend).toHaveBeenCalledOnce()
    rerender(<Composer {...props} initialDraft={initialDraft} />)
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(false)
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('test')
  } finally { vi.useRealTimers() }
})

it('searches Claude files through its Provider and sends the absolute path, including spaces and Unicode', async () => {
  const { runtime } = await import('../../core/runtime/bridge')
  const { appServer } = await import('../../core/runtime/appServerClient')
  const codex = vi.spyOn(appServer, 'fuzzyFileSearch')
  const search = vi.spyOn(runtime, 'searchClaudeFiles').mockResolvedValue({ files: [{ root: '/repo', path: 'dir/文 件.txt', file_name: '文 件.txt', match_type: 'file' }] })
  const onSend = vi.fn().mockResolvedValue(undefined)
  render(<Composer {...props} provider="claude" workspaceRoot="/repo" onSend={onSend} />)
  const input = screen.getByPlaceholderText('给 Claude 发送消息') as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: '@文件', selectionStart: 3 } })
  const option = await screen.findByRole('option', { name: /文 件.txt/ })
  await act(async () => { fireEvent.click(option) })
  expect(input.value).toBe('[文 件.txt] ')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送消息' })) })
  expect(onSend.mock.calls[0][0]).toEqual([{ type: 'text', text: '/repo/dir/文 件.txt ', text_elements: [] }])
  expect(codex).not.toHaveBeenCalled()
  search.mockRestore(); codex.mockRestore()
})

it('selects a Claude native Skill, retains its workspace in the draft and sends a typed selection', async () => {
  const { runtime } = await import('../../core/runtime/bridge')
  const { appServer } = await import('../../core/runtime/appServerClient')
  const codex = vi.spyOn(appServer, 'listSkills')
  const load = vi.spyOn(runtime, 'listClaudeSkills').mockResolvedValue({ data: [{ name: 'plugin:review', description: 'Review changes', argumentHint: '' }] })
  const onSend = vi.fn().mockResolvedValue(undefined)
  let draft: ComposerDraft | undefined
  render(<Composer {...props} provider="claude" workspaceRoot="/repo" onSend={onSend} onDraftChange={value => { draft = value }} />)
  const input = screen.getByPlaceholderText('给 Claude 发送消息') as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: '$review', selectionStart: 7 } })
  fireEvent.click(await screen.findByRole('option', { name: /plugin:review/ }))
  expect(draft?.attachments[0].claudeCwd).toBe('/repo')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送消息' })) })
  expect(onSend.mock.calls[0][0]).toContainEqual({ type: 'claudeSkill', name: 'plugin:review', cwd: '/repo' })
  expect(onSend.mock.calls[0][0].some((item: { type: string }) => item.type === 'skill')).toBe(false)
  expect(codex).not.toHaveBeenCalled()
  load.mockRestore(); codex.mockRestore()
})

it('deleting a Claude Skill selection cancels activation and failed sends retain the draft', async () => {
  const onSend = vi.fn().mockRejectedValue(new Error('fixture unavailable'))
  const path = 'claude-skill:%2Frepo/demo'
  render(<Composer {...props} provider="claude" workspaceRoot="/repo" onSend={onSend} initialDraft={{
    text: '$demo manual $demo', collapsedPastes: [{ start: 0, end: 5, label: '$demo', content: '$demo', reference: { kind: 'skill', name: 'demo', path } }],
    attachments: [{ kind: 'skill', name: 'demo', path, claudeCwd: '/repo' }],
  }} />)
  const input = screen.getByPlaceholderText('给 Claude 发送消息') as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: 'manual $demo' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送消息' })) })
  expect(onSend.mock.calls[0][0]).toEqual([{ type: 'text', text: 'manual $demo', text_elements: [] }])
  expect(input.value).toBe('manual $demo')
})

it('rejects a restored Claude Skill from a different workspace without clearing the draft', async () => {
  const onSend = vi.fn()
  render(<Composer {...props} provider="claude" workspaceRoot="/other" onSend={onSend} initialDraft={{ text: '$demo', collapsedPastes: [],
    attachments: [{ kind: 'skill', name: 'demo', path: 'claude-skill:%2Frepo/demo', claudeCwd: '/repo' }] }} />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送消息' })) })
  expect(onSend).not.toHaveBeenCalled()
  expect(screen.getByText(/Skill 的 Provider 或工作区已变化/)).toBeTruthy()
  expect((screen.getByPlaceholderText('给 Claude 发送消息') as HTMLTextAreaElement).value).toBe('$demo')
})

it('does not move the caret back when typing a Skill trigger before the file-selection frame runs', async () => {
  const { runtime } = await import('../../core/runtime/bridge')
  const search = vi.spyOn(runtime, 'searchClaudeFiles').mockResolvedValue({ files: [{ root: '/repo', path: 'a.ts', file_name: 'a.ts', match_type: 'file' }] })
  const load = vi.spyOn(runtime, 'listClaudeSkills').mockResolvedValue({ data: [] })
  const frames: FrameRequestCallback[] = []
  const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frames.push(callback); return frames.length })
  render(<Composer {...props} provider="claude" workspaceRoot="/repo" />)
  const input = screen.getByPlaceholderText('给 Claude 发送消息') as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: '@a', selectionStart: 2 } })
  fireEvent.click(await screen.findByRole('option', { name: /a.ts/ }))
  fireEvent.change(input, { target: { value: '[a.ts] $', selectionStart: 8 } })
  act(() => { frames.forEach(frame => frame(0)) })
  expect(input.selectionStart).toBe(8)
  search.mockRestore(); load.mockRestore(); raf.mockRestore()
})

it('preserves a saved model that is missing from the refreshed catalog', () => {
  const sol = {
    id: 'sol', model: 'sol', displayName: 'Sol', description: '', hidden: false, isDefault: true,
    defaultReasoningEffort: 'medium', inputModalities: ['text'],
    supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: '' }],
  }
  const changed = vi.fn()
  render(<Composer {...props} models={[sol]} settings={{ ...props.settings, model: 'astra' }} onSettingsChange={changed} />)
  const select = screen.getByRole<HTMLSelectElement>('combobox', { name: '模型' })
  expect(select.value).toBe('astra')
  expect(select.selectedOptions[0].textContent).toBe('astra（当前不可用）')
  expect(changed).not.toHaveBeenCalled()
})

it('keeps the child provider on each relay parent across switches and rolls back failed saves', async () => {
  const saved = new Map<string, string>()
  const read = vi.spyOn(runtime, 'getAppState').mockImplementation(async key => saved.get(key) ?? null)
  const write = vi.spyOn(runtime, 'setAppState').mockImplementation(async (key, value) => { saved.set(key, value) })
  try {
    const view = render(<Composer {...props} threadId="ordinary" />)
    expect(screen.queryByLabelText('新建子会话类型')).toBeNull()
    const select = () => screen.getByLabelText<HTMLSelectElement>('新建子会话类型')
    view.rerender(<Composer {...props} relay threadId="one" working />)
    await waitFor(() => expect(select().value).toBe('auto'))
    fireEvent.change(select(), { target: { value: 'superbot' } })
    await waitFor(() => expect(select().value).toBe('superbot'))
    expect(saved.get('relayChildProvider:one')).toBe('"superbot"')
    view.rerender(<Composer {...props} relay provider="claude" threadId="two" />)
    await waitFor(() => expect(select().value).toBe('auto'))
    write.mockRejectedValueOnce(new Error('offline'))
    fireEvent.change(select(), { target: { value: 'codex' } })
    await screen.findByText(/保存子会话类型失败/)
    expect(select().value).toBe('auto')
    view.rerender(<Composer {...props} relay threadId="one" />)
    await waitFor(() => expect(select().value).toBe('superbot'))
  } finally {
    read.mockRestore()
    write.mockRestore()
  }
})

it('keeps permissions visible and settings accessible in the compact learning composer', () => {
  const onSettingsChange = vi.fn()
  render(<Composer {...props} studyLabel="学习导师" onSettingsChange={onSettingsChange} />)
  expect(screen.getByPlaceholderText(/给学习导师发消息/)).toBeTruthy()
  expect(screen.getByText('完全访问')).toBeTruthy()
  expect(screen.queryByLabelText('审批模式')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '对话设置' }))
  expect(screen.getByLabelText('审批模式')).toBeTruthy()
  expect(screen.getByLabelText('模型')).toBeTruthy()
  expect(onSettingsChange).not.toHaveBeenCalled()
})
