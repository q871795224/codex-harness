import { useEffect, useId, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { runtime, type RelayParentPromptSettings } from '../../core/runtime/bridge'
import './RelayWorkflow.css'

const providerIds = ['codex', 'claude'] as const
const providers = {
  codex: { name: 'Codex', instructions: 'developerInstructions', input: 'turn/start.input', tools: 'dynamicTools' },
  claude: { name: 'Claude', instructions: 'systemPrompt', input: 'role: user', tools: 'SDK MCP' },
}

export function RelayWorkflow() {
  const id = useId()
  const [provider, setProvider] = useState<keyof typeof providers>('codex')
  const [settings, setSettings] = useState<RelayParentPromptSettings | null>(null)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState<string | null>(null)
  const detail = providers[provider]

  useEffect(() => {
    let disposed = false
    void runtime.relayParentPromptSettings().then(result => {
      if (disposed) return
      setSettings(result)
      setDraft(result.prompt)
    }).catch(error => { if (!disposed) setError(String(error)) })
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

  return <div className="relay-workflow">
    <section className="relay-prompt-flow" aria-labelledby={id + '-flow'}>
      <h2 id={id + '-flow'}>首轮请求流程</h2>
      <div className="relay-flow-diagram">
        <span className="relay-flow-node relay-flow-source">用户输入</span>
        <div className="relay-flow-branches">
          {providerIds.map(key => <div key={key} className="relay-flow-lane">
            <button type="button" className="relay-flow-edge"
              aria-label={'发往 ' + providers[key].name + ' 父会话的首轮请求'}
              aria-pressed={provider === key} aria-controls={id + '-request'}
              onClick={() => setProvider(key)}>
              <span>首轮请求</span><ArrowRight aria-hidden="true" size={20} />
            </button>
            <span className="relay-flow-node"><strong>{providers[key].name}</strong><span>父会话</span></span>
          </div>)}
        </div>
      </div>
    </section>

    <section id={id + '-request'} className="relay-prompt-inspector" aria-labelledby={id + '-heading'}>
      <header><h2 id={id + '-heading'}>发往 {detail.name} 父会话</h2></header>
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
      {provider === 'claude' && settings && <details className="relay-prompt-tools">
        <summary>查看 Claude 指令预览</summary>
        <pre>{draft.replaceAll('harness_session_', 'mcp__harness__harness_session_')}</pre>
      </details>}

      <div className="title-prompt-actions">
        <button type="button" disabled={!settings || saving || draft === settings.defaultPrompt}
          onClick={() => { if (settings) edit(settings.defaultPrompt) }}>恢复默认</button>
        <button type="button" className="primary" disabled={!settings || saving || !draft.trim() || draft === settings.prompt}
          onClick={() => void save()}>{saving ? '保存中…' : '保存设置'}</button>
      </div>
      {!settings && !error && <p role="status">正在读取父会话指令…</p>}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  </div>
}
