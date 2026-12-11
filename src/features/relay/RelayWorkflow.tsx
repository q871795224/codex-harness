import { useEffect, useId, useState } from 'react'
import { ArrowDown, ArrowLeft, Repeat2 } from 'lucide-react'
import { runtime, type RelayDispatchPrompt, type RelayDispatchPromptSettings, type RelayParentPromptSettings } from '../../core/runtime/bridge'
import { RelayDispatchInspector, relayPromptWithPreferences, type DispatchEdge, type DispatchMode } from './RelayDispatchInspector'
import './RelayWorkflow.css'

const dispatchRequests = {
  superbotFirst: { edge: 'superbot', mode: 'first', title: 'SuperBot 首次派发' },
  superbotFollowUp: { edge: 'superbot', mode: 'followUp', title: 'SuperBot 续派' },
  codexTakeover: { edge: 'codexChild', mode: 'first', title: '本机 Codex 接手' },
  codexFollowUp: { edge: 'codexChild', mode: 'followUp', title: '本机 Codex 续派' },
} as const satisfies Record<string, { edge: DispatchEdge; mode: DispatchMode; title: string }>

type WorkflowEdge = 'parent' | keyof typeof dispatchRequests

function FlowArrow({ label, name, selected, controls, onClick }: {
  label: string
  name: string
  selected: boolean
  controls: string
  onClick: () => void
}) {
  return <button type="button" className="relay-flow-edge"
    aria-label={name} aria-pressed={selected} aria-controls={controls} onClick={onClick}>
    <span>{label}</span><ArrowDown aria-hidden="true" size={16} />
  </button>
}

const providers = {
  codex: { name: 'Codex', instructions: 'developerInstructions', input: 'turn/start.input', tools: 'dynamicTools' },
  claude: { name: 'Claude', instructions: 'systemPrompt', input: 'role: user', tools: 'SDK MCP' },
}

export function RelayWorkflow() {
  const id = useId()
  const [edge, setEdge] = useState<WorkflowEdge>('parent')
  const [provider, setProvider] = useState<keyof typeof providers>('codex')
  const [dispatch, setDispatch] = useState<RelayDispatchPromptSettings | null>(null)
  const [dispatchDraft, setDispatchDraft] = useState<RelayDispatchPrompt | null>(null)
  const [dispatchLoadError, setDispatchLoadError] = useState<string | null>(null)
  const [settings, setSettings] = useState<RelayParentPromptSettings | null>(null)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState<string | null>(null)
  const detail = edge === 'parent' ? providers[provider] : null
  const dispatchRequest = edge === 'parent' ? null : dispatchRequests[edge]
  const alternate = provider === 'codex' ? 'claude' : 'codex'
  const inspectorId = id + '-request'
  const savedPreferences = dispatch?.prompt.preferences ?? ''
  let parentPreview = relayPromptWithPreferences(draft, savedPreferences, dispatch?.preferencesHeading ?? '')
  if (provider === 'claude') {
    parentPreview = parentPreview.replaceAll('harness_session_', 'mcp__harness__harness_session_')
  }

  useEffect(() => {
    let disposed = false
    void runtime.relayParentPromptSettings().then(result => {
      if (disposed) return
      setSettings(result)
      setDraft(result.prompt)
    }).catch(error => { if (!disposed) setError(String(error)) })
    void runtime.relayDispatchPromptSettings().then(result => {
      if (disposed) return
      setDispatch(result)
      setDispatchDraft(result.prompt)
    }).catch(error => { if (!disposed) setDispatchLoadError(String(error)) })
    return () => { disposed = true }
  }, [])

  function edit(prompt: string) {
    setDraft(prompt)
    setStatus('')
    setError(null)
  }

  async function save() {
    if (!settings || saving || !draft.trim()) return
    setSaving(true)
    setStatus('')
    setError(null)
    try {
      const result = await runtime.saveRelayParentPrompt(draft === settings.defaultPrompt ? null : draft)
      setSettings(result)
      setDraft(result.prompt)
      setStatus('已保存。Claude 下次执行时加载，Codex 新建或由 App Server 重新加载会话时生效。')
    } catch (error) {
      setError(String(error))
    } finally {
      setSaving(false)
    }
  }

  async function saveDispatch() {
    if (!dispatchDraft || saving) return
    setSaving(true)
    setError(null)
    setStatus('')
    try {
      const result = await runtime.saveRelayDispatchPrompt(dispatchDraft)
      setDispatch(result)
      setDispatchDraft(result.prompt)
      setStatus('已保存。子会话使用创建时的设定。Claude 父会话下一轮读取，Codex 父会话在新建或重新加载时读取。')
    } catch (error) {
      setError(String(error))
    } finally {
      setSaving(false)
    }
  }

  return <div className="relay-workflow">
    <section className="relay-prompt-flow" aria-labelledby={id + '-flow'}>
      <h2 id={id + '-flow'}>路由流程</h2>
      <div className="relay-flow-diagram">
        <span className="relay-flow-node relay-flow-source">用户输入</span>
        <FlowArrow label="首轮请求" name="查看父会话首轮请求"
          controls={inspectorId} selected={edge === 'parent'} onClick={() => setEdge('parent')} />
        <div className="relay-flow-parent">
          <span className="relay-flow-node"><strong>父会话</strong><span>{providers[provider].name}</span></span>
          <button type="button" className="relay-flow-provider"
            aria-label={'切换父会话预览到 ' + providers[alternate].name} aria-controls={inspectorId}
            title={'切换预览到 ' + providers[alternate].name} onClick={() => {
              setProvider(alternate)
              setEdge('parent')
            }}><Repeat2 aria-hidden="true" size={16} /></button>
        </div>

        <div className="relay-flow-workers">
          <span className="relay-flow-stem" aria-hidden="true" />
          <div className="relay-flow-branches">
            <FlowArrow label="首次派发" name="查看 SuperBot 首次派发"
              controls={inspectorId} selected={edge === 'superbotFirst'} onClick={() => setEdge('superbotFirst')} />
            <FlowArrow label="续派" name="查看 SuperBot 续派"
              controls={inspectorId} selected={edge === 'superbotFollowUp'} onClick={() => setEdge('superbotFollowUp')} />
          </div>
          <span className="relay-flow-stem" aria-hidden="true" />
          <span className="relay-flow-node"><strong>SuperBot</strong><span>子会话</span></span>
          <FlowArrow label="受阻后，用户选择接手" name="查看本机 Codex 接手"
            controls={inspectorId} selected={edge === 'codexTakeover'} onClick={() => setEdge('codexTakeover')} />
          <span className="relay-flow-node relay-flow-codex-child"><strong>本机 Codex</strong><span>子会话</span></span>

          <div className={`relay-flow-direct${edge === 'codexFollowUp' ? ' selected' : ''}`}>
            <span className="relay-flow-direct-wire" aria-hidden="true"><ArrowLeft size={16} /></span>
            <button type="button" className="relay-flow-direct-edge" aria-label="查看本机 Codex 续派"
              aria-pressed={edge === 'codexFollowUp'} aria-controls={inspectorId}
              onClick={() => setEdge('codexFollowUp')}><span>续派</span></button>
          </div>
        </div>
      </div>
    </section>

    <section id={inspectorId} className="relay-prompt-inspector" aria-labelledby={id + '-heading'}>
      <header><h2 id={id + '-heading'}>{detail ? '发往 ' + detail.name + ' 父会话' : dispatchRequest?.title}</h2></header>
      {detail && <>
        <ol className="relay-prompt-parts" aria-label="消息与指令">
          {provider === 'codex' && <li className="relay-prompt-placeholder"><code>{'{{Codex 原生基础指令}}'}</code></li>}
          <li className="relay-prompt-editor">
            <div className="relay-prompt-field">
              <label htmlFor={id + '-prompt'}>Harness 父会话指令</label>
              <code>{detail.instructions}</code>
            </div>
            <textarea id={id + '-prompt'} value={draft} disabled={!settings || saving}
              aria-describedby={id + '-scope'} spellCheck={false} rows={12}
              onChange={event => edit(event.target.value)} />
            <p id={id + '-scope'}>Codex 和 Claude 共用这段指令。</p>
          </li>
          <li className="relay-prompt-placeholder"><code>{'{{用户输入}}'}</code><code>{detail.input}</code></li>
        </ol>

        <details className="relay-prompt-tools">
          <summary>工具定义 <code>{detail.tools}</code></summary>
          {provider === 'codex' && <p>显示新建会话注册的工具。已有 Codex 会话沿用创建时的工具。</p>}
          {settings?.tools.map(tool => {
            const name = provider === 'claude' ? 'mcp__harness__' + tool.name : tool.name
            const definition = provider === 'codex'
              ? tool
              : { name, description: tool.description, inputSchema: tool.inputSchema }
            return <details key={tool.name}>
              <summary><code>{name}</code></summary>
              <pre>{JSON.stringify(definition, null, 2)}</pre>
            </details>
          })}
        </details>
        {(provider === 'claude' || savedPreferences.trim()) && settings && <details className="relay-prompt-tools">
          <summary>查看合成指令</summary>
          <pre>{parentPreview}</pre>
        </details>}

        <div className="title-prompt-actions">
          <button type="button" disabled={!settings || saving || draft === settings.defaultPrompt}
            onClick={() => { if (settings) edit(settings.defaultPrompt) }}>恢复默认</button>
          <button type="button" className="primary" disabled={!settings || saving || !draft.trim() || draft === settings.prompt}
            onClick={() => void save()}>{saving ? '保存中…' : '保存设置'}</button>
        </div>
        {!settings && !error && <p role="status">正在读取父会话指令…</p>}
      </>}
      {dispatchRequest && <>
        <RelayDispatchInspector edge={dispatchRequest.edge} mode={dispatchRequest.mode} settings={dispatch}
          draft={dispatchDraft} onEdit={value => { setDispatchDraft(value); setStatus(''); setError(null) }}
          onSave={() => void saveDispatch()} saving={saving} />
        {!dispatch && !dispatchLoadError && <p role="status">正在读取派发设置…</p>}
        {dispatchLoadError && <p role="alert">{dispatchLoadError}</p>}
      </>}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  </div>
}
