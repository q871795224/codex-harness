import { useId } from 'react'
import type { RelayDispatchPrompt, RelayDispatchPromptSettings } from '../../core/runtime/bridge'

export type DispatchEdge = 'superbot' | 'codexChild'
export type DispatchMode = 'first' | 'followUp'

export function relayPromptWithPreferences(base: string, preferences: string, heading: string) {
  return preferences.trim() ? `${base}\n\n${heading}\n${preferences.trim()}` : base
}

export function RelayDispatchInspector({ edge, mode, onMode, settings, draft, onEdit, onSave, saving }: {
  edge: DispatchEdge
  mode: DispatchMode
  onMode: (mode: DispatchMode) => void
  settings: RelayDispatchPromptSettings | null
  draft: RelayDispatchPrompt | null
  onEdit: (draft: RelayDispatchPrompt) => void
  onSave: () => void
  saving: boolean
}) {
  const id = useId()
  const superbot = edge === 'superbot'
  const field = superbot ? 'superbotPrefix' : 'codexInstructions'
  const title = superbot ? 'SuperBot 固定前缀' : 'Codex 子会话固定指令'
  const dirty = Boolean(draft && settings && (
    draft.superbotPrefix !== settings.prompt.superbotPrefix ||
    draft.codexInstructions !== settings.prompt.codexInstructions ||
    draft.preferences !== settings.prompt.preferences
  ))
  const instructions = draft && settings
    ? relayPromptWithPreferences(superbot ? draft.superbotPrefix.trimEnd() : draft.codexInstructions, draft.preferences, settings.preferencesHeading)
    : ''

  return <>
    <div className="relay-dispatch-mode" role="group" aria-label="派发类型">
      <button type="button" aria-pressed={mode === 'first'} onClick={() => onMode('first')}>{superbot ? '首次派发' : '接手首轮'}</button>
      <button type="button" aria-pressed={mode === 'followUp'} onClick={() => onMode('followUp')}>续派</button>
    </div>

    {mode === 'followUp' ? <>
      <p>父会话通过 send 把本轮补充发给原子会话。</p>
      <ol className="relay-prompt-parts" aria-label="续派请求">
        <li className="relay-prompt-placeholder"><code>{superbot ? '{{SuperBot 原生指令与工具}}' : '{{Codex 原生基础指令与工具}}'}</code></li>
        {!superbot && <li className="relay-prompt-placeholder"><code>{'{{接手时的固定指令与派发偏好}}'}</code><code>developerInstructions</code></li>}
        <li className="relay-prompt-placeholder"><code>{'{{子会话历史}}'}</code></li>
        <li className="relay-prompt-placeholder"><code>{'{{父会话生成的 message}}'}</code><code>send.message</code></li>
      </ol>
    </> : <>
      <p>{superbot ? '父会话通过 spawn 新建 SuperBot 子会话。' : 'SuperBot 受阻后，用户可选择由本机 Codex 接手。'}</p>
      <div className="relay-dispatch-fields">
        <label htmlFor={id + '-instructions'}>{title}</label>
        <textarea id={id + '-instructions'} rows={4} spellCheck={false} value={draft?.[field] ?? ''} disabled={!draft || saving}
          onChange={event => { if (draft) onEdit({ ...draft, [field]: event.target.value }) }} />
        <label htmlFor={id + '-preferences'}>派发偏好（父子会话共用）</label>
        <textarea id={id + '-preferences'} rows={4} spellCheck={false} value={draft?.preferences ?? ''} disabled={!draft || saving}
          placeholder="例如：实现类任务完成验证后，优先开 Draft MR 供 review。"
          onChange={event => { if (draft) onEdit({ ...draft, preferences: event.target.value }) }} />
      </div>
    </>}
    {dirty && mode === 'followUp' && <p>有未保存的派发设置。</p>}
    {(mode === 'first' || dirty) && <div className="title-prompt-actions">
      {mode === 'first' && <button type="button" disabled={!settings || !draft || saving || draft[field] === settings.defaults[field]}
        onClick={() => { if (settings && draft) onEdit({ ...draft, [field]: settings.defaults[field] }) }}>恢复固定指令默认值</button>}
      <button type="button" className="primary" disabled={!dirty || saving || !draft?.superbotPrefix.trim() || !draft?.codexInstructions.trim()}
        onClick={onSave}>{saving ? '保存中…' : '保存派发设置'}</button>
    </div>}
    {mode === 'first' && <details className="relay-prompt-tools">
        <summary>首轮请求预览</summary>
        {superbot ? <pre>{'{{SuperBot 原生指令与工具}}\n\n用户消息\n' + instructions + '\n\n{{父会话生成的 task}}'}</pre>
          : <pre>{'{{Codex 原生基础指令}}\n\ndeveloperInstructions\n' + instructions +
            '\n\nturn/start.input\n' + (settings?.codexHandoffPreview ?? '') + '\n\n{{Codex 可用工具}}'}</pre>}
      </details>}
  </>
}
