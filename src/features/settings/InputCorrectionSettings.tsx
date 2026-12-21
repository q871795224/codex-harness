import { useEffect, useRef, useState } from 'react'
import { parseReplacement } from '../../core/input-correction/engine'
import { loadCorrectionSettings, saveCorrectionSettings, useCorrectionSettings } from '../../core/input-correction/settings'
import { runtime } from '../../core/runtime/bridge'
import { CORRECTION_MODEL } from '../../core/input-correction/model'

export function InputCorrectionSettings() {
  const settings = useCorrectionSettings()
  const [dictionary, setDictionary] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [hasKey, setHasKey] = useState(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; void loadCorrectionSettings().catch((e) => setError(String(e))).finally(() => { if (mounted.current) setLoading(false) }); return () => { mounted.current = false } }, [])
  useEffect(() => { void runtime.compassHasKey().then(value => { if (mounted.current) setHasKey(value) }).catch(() => { if (mounted.current) setError('无法读取 Compass 密钥状态') }) }, [])
  const savedDictionary = settings.rules.map((rule) => `${rule.from} → ${rule.to}`).join('\n')
  useEffect(() => { setDictionary(savedDictionary) }, [savedDictionary])
  const save = async () => {
    setBusy(true); setError('')
    try {
      const rules = dictionary.split('\n').filter((line) => line.trim()).map(parseReplacement)
      await saveCorrectionSettings({ ...settings, rules })
      setStatus('词库已保存')
    } catch (e) { setError(String(e)) }
    finally { setBusy(false) }
  }
  const toggle = async (patch: { enabled?: boolean; quotes?: boolean; modelEnabled?: boolean }) => {
    setError('')
    if (patch.modelEnabled && !hasKey) { setError('请先在 Compass 设置中保存 API Key'); return }
    setBusy(true)
    try { await saveCorrectionSettings({ ...settings, ...patch }) } catch (e) { setError(String(e)) }
    finally { setBusy(false) }
  }
  return <div className="settings-section codex-settings"><section className="codex-setting-card">
    <div className="settings-section-title"><div><h3>输入自动纠正</h3><p>本地词库与模型纠正可分别开启。纠正后需要调整时，直接在输入框编辑。</p></div></div>
    <div className="settings-row-list">
      <label className="settings-row"><span>自动替换关键词</span><input type="checkbox" checked={settings.enabled} disabled={busy || loading} onChange={(event) => void toggle({ enabled: event.target.checked })} /></label>
      <label className="settings-row"><span>中文正文引号配对<small>修正双引号的方向与中文样式，代码和路径保持原样。</small></span><input type="checkbox" checked={settings.quotes} disabled={busy || loading} onChange={(event) => void toggle({ quotes: event.target.checked })} /></label>
      <label className="settings-row"><span>模型纠正<small>开启后，手输和语音草稿遇到标点或换行时按句发送到公司 Compass（{CORRECTION_MODEL}）。汉字按字、英文按词计数，至少 4 个才检查。粘贴内容、代码和路径会遮蔽。发送消息无需等待纠正。</small></span><input aria-label="模型纠正" type="checkbox" checked={settings.modelEnabled === true} disabled={busy || loading} onChange={(event) => void toggle({ modelEnabled: event.target.checked })} /></label>
    </div>
    <p>{hasKey ? '复用已保存的 Compass API Key。' : '尚未配置密钥，请到 Compass 设置中保存。'}模型纠正默认关闭，不更改 Compass 通用模型。</p>
    <button type="button" disabled={busy || loading || !hasKey} onClick={() => {
      setBusy(true); setError(''); setStatus('')
      void runtime.correctInput({ text: '请检察一下接口。', context: '' })
        .then(() => { if (mounted.current) setStatus('模型纠正连接正常') })
        .catch(e => { if (mounted.current) setError(String(e)) })
        .finally(() => { if (mounted.current) setBusy(false) })
    }}>测试模型连接</button>
    <label className="title-prompt-field"><span>替换词库（每行：原词 → 替换词）</span><textarea aria-label="替换词库" value={dictionary} disabled={busy || loading} onChange={(event) => setDictionary(event.target.value)} spellCheck={false} placeholder="绘画 → 会话" /></label>
    <p>词库存储在本机，不随 Git 同步。每行一条规则；添加、修改或删除对应行后保存。</p>
    <div className="title-prompt-actions">
      <button type="button" className="primary" disabled={busy || loading} onClick={() => void save()}>保存词库</button>
    </div>
    {status && <p role="status">{status}</p>}{error && <p role="alert">{error}</p>}
  </section></div>
}
