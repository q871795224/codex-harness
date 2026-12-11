import { notifications } from '../../core/notifications/service'
import { PetSettings } from '../desktop-pet/PetSettings'
import { useSettingsReload } from '../../core/runtime/settingsEvents'
import { InputCorrectionSettings } from './InputCorrectionSettings'
import { CompassSettings } from './CompassSettings'
import { RouterSettings } from './RouterSettings'
import { RelayPromptSettings } from './RelayPromptSettings'
import { HistorySettings } from './HistorySettings'
import type { useCodexUpdate } from '../codex/useCodexUpdate'
import { MemorySettings } from './MemorySettings'
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Activity, ArrowDown, ArrowUp, Blocks, BrainCircuit, CircleHelp, FolderOpen, GitBranch, GripVertical, Keyboard, LoaderCircle, MessageSquareText, Minus, Moon, Palette, PawPrint, Plus, Power, RefreshCw, Server, Sparkles, Sun, Type, X } from 'lucide-react'
import { usePluginHost } from '../../core/plugins/react'
import type { CodexSkill, FollowUpMode, FontSize, FontSizeArea, FontSizePreferences, HarnessActionId, HarnessActionShortcuts, RecapGenerationSettings, RuntimeVersions, SendShortcut, Theme, Thread, ThreadTitleGenerationSettings, Workspace } from '../../core/domain/codex'
import { DEFAULT_FONT_SIZES, DEFAULT_RECAP_GENERATION, DEFAULT_THREAD_TITLE_GENERATION, MAX_FONT_SIZE, MIN_FONT_SIZE, threadTitle } from '../../core/domain/codex'
import { runtime } from '../../core/runtime/bridge'
import {
  DEFAULT_HANDOVER_PROMPT,
  DEFAULT_HANDOVER_TEMPLATE,
  HANDOVER_PROMPT_FILE_NAME,
  HANDOVER_TEMPLATE_FILE_NAME,
} from '../handover/templates'
import { appServer } from '../../core/runtime/appServerClient'
import type { HarnessPlugin, PluginInstanceRecord, PluginInstanceStatus, PluginScope, PluginScopeKind } from '../../extensions/types'
import type { ClaudeModel } from '../../core/claude/types'
import type { useCodexCore } from '../codex/useCodexCore'
import { mcpNeedsAttention, mcpStatusLabel } from '../codex/mcpStatus'
import { fastServiceTier, fastServiceTierTooltip } from '../codex/serviceTier'
import { conflictingAction, formatShortcut, harnessActionDefinitions, shortcutFromEvent } from '../actions/harnessActions'
import { ConversationStats } from '../conversation/ConversationStats'
import { WorkspaceSettings } from './WorkspaceSettings'
import { ClaudeDefaultModelSettings } from './ClaudeDefaultModelSettings'
import {
  conversationStatDefinition,
  type ConversationStatId,
  type ConversationStatsData,
  type ConversationStatsPreferences,
} from '../conversation/conversationStatsConfig'

interface SettingsDialogProps {
  initialPage?: SettingsPage
  onRestoreCodexProvider?: () => Promise<void>
  workspaces: Workspace[]
  onAddWorkspace: () => Promise<unknown>
  onRemoveWorkspace: (root: string) => void

  sidebarUnpinnedCount: number
  onSidebarUnpinnedCount: (count: number) => void
  theme: Theme
  fontSizes: FontSizePreferences
  sendShortcut: SendShortcut
  followUpMode: FollowUpMode
  actionShortcuts: HarnessActionShortcuts
  selectedWorkspaceRoot: string | null
  codexUpdate: Pick<ReturnType<typeof useCodexUpdate>, 'status' | 'loading' | 'updating' | 'check'>
  codex: ReturnType<typeof useCodexCore>
  claudeModels?: ClaudeModel[]
  threadTitleGeneration: ThreadTitleGenerationSettings
  recapGeneration: RecapGenerationSettings
  conversationStats: ConversationStatsPreferences
  conversationStatsData: ConversationStatsData
  onTheme: (theme: Theme) => void
  onFontSize: (area: FontSizeArea, fontSize: FontSize) => void
  onResetFontSizes: () => void
  onSendShortcut: (shortcut: SendShortcut) => void
  onFollowUpMode: (mode: FollowUpMode) => void
  onActionShortcut: (actionId: HarnessActionId, shortcut: string) => void
  onResetActionShortcuts: () => void
  onThreadTitleGeneration: (settings: ThreadTitleGenerationSettings) => void
  onRecapGeneration: (settings: RecapGenerationSettings) => void
  onConversationStats: (preferences: ConversationStatsPreferences) => void
  onOpenPlugins: () => void
  onClose: () => void
}

interface PluginSettingsDialogProps {
  workspaces: Workspace[]
  threads: Thread[]
  selectedThreadId: string | null
  models: ReturnType<typeof useCodexCore>['models']
  onOpenSettings: () => void
  onClose: () => void
}

type SettingsPage = 'desktop-pet' | 'input-correction' | 'router' | 'relay' | 'history' | 'workspaces' | 'appearance' | 'conversation-stats' | 'keyboard' | 'models' | 'compass' | 'thread-title' | 'recap' | 'memory' | 'handover' | 'skills' | 'mcp'

const fontSizeAreas: Array<{ area: FontSizeArea; label: string }> = [
  { area: 'navigation', label: '导航与列表' },
  { area: 'conversation', label: '会话与输入' },
  { area: 'settings', label: '设置界面' },
  { area: 'plugins', label: '插件界面' },
]

export function SettingsDialog({ workspaces, onAddWorkspace, onRemoveWorkspace, sidebarUnpinnedCount, onSidebarUnpinnedCount, theme, fontSizes, sendShortcut, followUpMode, actionShortcuts, selectedWorkspaceRoot, codex, codexUpdate, claudeModels = [], threadTitleGeneration, recapGeneration, conversationStats, conversationStatsData, initialPage = 'appearance', onRestoreCodexProvider, onTheme, onFontSize, onResetFontSizes, onSendShortcut, onFollowUpMode, onActionShortcut, onResetActionShortcuts, onThreadTitleGeneration, onRecapGeneration, onConversationStats, onOpenPlugins, onClose }: SettingsDialogProps) {
  const [page, setPage] = useState<SettingsPage>(initialPage)
  const [versions, setVersions] = useState<RuntimeVersions | null>(null)
  const [versionsLoading, setVersionsLoading] = useState(true)
  const [versionsError, setVersionsError] = useState<string | null>(null)
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null)
  const pageMeta: Record<SettingsPage, { heading: string; kicker: string }> = {
    workspaces: { heading: '工作区', kicker: 'WORKSPACES' },
    'desktop-pet': { heading: '桌面宠物', kicker: 'DESKTOP PET' },
    appearance: { heading: '外观', kicker: 'APPEARANCE' },
    history: { heading: '会话历史', kicker: 'CONVERSATION' },
    'conversation-stats': { heading: '底部信息', kicker: 'CONVERSATION' },
    keyboard: { heading: '快捷键', kicker: 'KEYBOARD' },
    models: { heading: '模型', kicker: 'CODEX' },
    compass: { heading: 'Compass', kicker: 'LLM' },
    'thread-title': { heading: '会话标题', kicker: 'AUTOMATION' },
    router: { heading: '工作区 Router', kicker: 'AUTOMATION' },
    relay: { heading: '路由会话', kicker: 'AUTOMATION' },
    recap: { heading: '会话回顾', kicker: 'AUTOMATION' },
    'input-correction': { heading: '输入纠正', kicker: 'CONVERSATION' },
    memory: { heading: '记忆', kicker: 'MEMORY' },
    handover: { heading: '交接', kicker: 'AUTOMATION' },
    skills: { heading: '技能', kicker: 'CODEX' },
    mcp: { heading: 'MCP', kicker: 'CODEX' },
  }

  const loadVersions = useCallback(async (checkUpdates = false) => {
    setVersionsLoading(true)
    setVersionsError(null)
    try {
      await Promise.all([
        runtime.getRuntimeVersions().then(setVersions),
        checkUpdates ? codexUpdate.check(true) : Promise.resolve(),
      ])
    } catch (error) {
      setVersionsError(error instanceof Error ? error.message : String(error))
    } finally {
      setVersionsLoading(false)
    }
  }, [codexUpdate.check])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  useEffect(() => {
    void loadVersions()
  }, [loadVersions])

  const openDiagnostics = useCallback(async () => {
    setDiagnosticsError(null)
    try {
      await runtime.openDiagnosticsDirectory()
    } catch (error) {
      setDiagnosticsError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  return (
    <div className="settings-backdrop" role="presentation" onMouseDown={onClose}>
      <section className="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title" onMouseDown={(event) => event.stopPropagation()}>
        <aside className="settings-nav" aria-label="设置菜单">
          <button type="button" className="settings-nav-brand settings-surface-switch" onClick={onOpenPlugins} title="切换到插件">
            <span className="settings-kicker">HARNESS</span>
            <h2>设置</h2>
          </button>
          <nav>
            <button type="button" className={page === 'workspaces' ? 'selected' : ''} aria-current={page === 'workspaces' ? 'page' : undefined} onClick={() => setPage('workspaces')}>
              <FolderOpen size={16} />工作区
            </button>
            <button type="button" className={page === 'appearance' ? 'selected' : ''} aria-current={page === 'appearance' ? 'page' : undefined} onClick={() => setPage('appearance')}>
              <Palette size={16} />外观
            </button>
            <button type="button" className={page === 'desktop-pet' ? 'selected' : ''} aria-current={page === 'desktop-pet' ? 'page' : undefined} onClick={() => setPage('desktop-pet')}>
              <PawPrint size={16} />桌面宠物
            </button>
            <button type="button" className={page === 'conversation-stats' ? 'selected' : ''} aria-current={page === 'conversation-stats' ? 'page' : undefined} onClick={() => setPage('conversation-stats')}>
              <Activity size={16} />底部信息
            </button>
            <button type="button" className={page === 'history' ? 'selected' : ''} aria-current={page === 'history' ? 'page' : undefined} onClick={() => setPage('history')}><MessageSquareText size={16} />会话历史</button>
            <button type="button" className={page === 'keyboard' ? 'selected' : ''} aria-current={page === 'keyboard' ? 'page' : undefined} onClick={() => setPage('keyboard')}>
              <Keyboard size={16} />快捷键
            </button>
            <button type="button" className={page === 'models' ? 'selected' : ''} aria-current={page === 'models' ? 'page' : undefined} onClick={() => setPage('models')}>
              <BrainCircuit size={16} />模型
            </button>
            <button type="button" className={page === 'compass' ? 'selected' : ''} aria-current={page === 'compass' ? 'page' : undefined} onClick={() => setPage('compass')}>
              <Server size={16} />Compass
            </button>
            <button type="button" className={page === 'thread-title' ? 'selected' : ''} aria-current={page === 'thread-title' ? 'page' : undefined} onClick={() => setPage('thread-title')}>
              <MessageSquareText size={16} />会话标题
            </button>
            <button type="button" className={page === 'router' ? 'selected' : ''} aria-current={page === 'router' ? 'page' : undefined} onClick={() => setPage('router')}><FolderOpen size={16} />工作区 Router</button>
            <button type="button" className={page === 'relay' ? 'selected' : ''} aria-current={page === 'relay' ? 'page' : undefined} onClick={() => setPage('relay')}><GitBranch size={16} />路由会话</button>
            <button type="button" className={page === 'recap' ? 'selected' : ''} aria-current={page === 'recap' ? 'page' : undefined} onClick={() => setPage('recap')}>
              <Sparkles size={16} />会话回顾
            </button>
            <button type="button" className={page === 'input-correction' ? 'selected' : ''} aria-current={page === 'input-correction' ? 'page' : undefined} onClick={() => setPage('input-correction')}><MessageSquareText size={16} />输入纠正</button>
            <button type="button" className={page === 'memory' ? 'selected' : ''} aria-current={page === 'memory' ? 'page' : undefined} onClick={() => setPage('memory')}>
              <BrainCircuit size={16} />记忆
            </button>
            <button type="button" className={page === 'handover' ? 'selected' : ''} aria-current={page === 'handover' ? 'page' : undefined} onClick={() => setPage('handover')}>
              <MessageSquareText size={16} />交接
            </button>
            <button type="button" className={page === 'skills' ? 'selected' : ''} aria-current={page === 'skills' ? 'page' : undefined} onClick={() => setPage('skills')}>
              <Sparkles size={16} />技能
            </button>
            <button type="button" className={page === 'mcp' ? 'selected' : ''} aria-current={page === 'mcp' ? 'page' : undefined} onClick={() => setPage('mcp')}>
              <Server size={16} />MCP
            </button>
          </nav>
        </aside>

        <div className="settings-panel">
          <header className="settings-panel-head">
            <div>
              <span className="settings-kicker">{pageMeta[page].kicker}</span>
              <h2 id="settings-title">{pageMeta[page].heading}</h2>
            </div>
            <button type="button" className="settings-close" onClick={onClose} aria-label="关闭设置"><X size={18} /></button>
          </header>

          {page === 'workspaces' && <WorkspaceSettings workspaces={workspaces} onAdd={onAddWorkspace} onRemove={onRemoveWorkspace} />}
          {page === 'desktop-pet' && <PetSettings />}
          {page === 'appearance' && <AppearanceSettings sidebarUnpinnedCount={sidebarUnpinnedCount} onSidebarUnpinnedCount={onSidebarUnpinnedCount} theme={theme} fontSizes={fontSizes} onTheme={onTheme} onFontSize={onFontSize} onResetFontSizes={onResetFontSizes} />}
          {page === 'conversation-stats' && <ConversationStatsSettings preferences={conversationStats} data={conversationStatsData} onChange={onConversationStats} />}
          {page === 'history' && <HistorySettings />}
          {page === 'keyboard' && <KeyboardSettings sendShortcut={sendShortcut} followUpMode={followUpMode} actionShortcuts={actionShortcuts} onSendShortcut={onSendShortcut} onFollowUpMode={onFollowUpMode} onActionShortcut={onActionShortcut} onResetActionShortcuts={onResetActionShortcuts} />}
          {page === 'models' && <><CodexProviderStatus onRestore={onRestoreCodexProvider} /><ModelsSettings codex={codex} claudeModels={claudeModels} /></>}
          {page === 'compass' && <CompassSettings />}
          {page === 'thread-title' && <ThreadTitleSettings codex={codex} settings={threadTitleGeneration} onChange={onThreadTitleGeneration} />}
          {page === 'router' && <RouterSettings models={codex.models} workspaces={workspaces} />}
          {page === 'relay' && <RelayPromptSettings />}
          {page === 'recap' && <RecapSettings codex={codex} settings={recapGeneration} onChange={onRecapGeneration} />}
          {page === 'memory' && <MemorySettings models={codex.models} />}
          {page === 'input-correction' && <InputCorrectionSettings />}
          {page === 'handover' && <HandoverSettings />}
          {page === 'skills' && <SkillsSettings workspaceRoot={selectedWorkspaceRoot} />}
          {page === 'mcp' && <McpSettings codex={codex} />}
          <SettingsVersions
            versions={versions}
            loading={versionsLoading || codexUpdate.loading || codexUpdate.updating}
            error={versionsError}
            updateStatus={codexUpdate.status}
            onRefresh={() => void loadVersions(true)}
            diagnosticsError={diagnosticsError}
            onOpenDiagnostics={() => void openDiagnostics()}
          />
        </div>
      </section>
    </div>
  )
}

export function PluginSettingsDialog({ workspaces, threads, selectedThreadId, models, onOpenSettings, onClose }: PluginSettingsDialogProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    <div className="settings-backdrop" role="presentation" onMouseDown={onClose}>
      <section className="settings-dialog plugin-dialog" role="dialog" aria-modal="true" aria-labelledby="plugin-settings-title" onMouseDown={(event) => event.stopPropagation()}>
        <PluginSettings
          workspaces={workspaces}
          threads={threads}
          selectedThreadId={selectedThreadId}
          models={models}
          onOpenSettings={onOpenSettings}
          onClose={onClose}
        />
      </section>
    </div>
  )
}

function ThreadTitleSettings({ codex, settings, onChange }: {
  codex: ReturnType<typeof useCodexCore>
  settings: ThreadTitleGenerationSettings
  onChange: (settings: ThreadTitleGenerationSettings) => void
}) {
  const [promptDraft, setPromptDraft] = useState(settings.prompt)
  const selectedModel = codex.models.find((model) => model.model === settings.model) ?? null
  const efforts = selectedModel?.supportedReasoningEfforts.map((option) => option.reasoningEffort) ?? [settings.effort]

  useEffect(() => setPromptDraft(settings.prompt), [settings.prompt])

  const selectModel = (modelId: string) => {
    const model = codex.models.find((candidate) => candidate.model === modelId)
    const effort = model?.supportedReasoningEfforts.some((option) => option.reasoningEffort === settings.effort)
      ? settings.effort
      : model?.defaultReasoningEffort ?? settings.effort
    onChange({ ...settings, model: modelId, effort })
  }

  return (
    <div className="settings-section codex-settings">
      <section className="codex-setting-card">
        <div className="settings-section-title"><MessageSquareText size={17} /><div><h3>自动命名</h3><p>首次发送消息时，用独立的只读 Codex 临时会话为 Codex 或 Claude 会话生成标题。</p></div></div>
        <div className="settings-row-list">
          <label className="settings-row">
            <span>模型</span>
            <select value={settings.model} disabled={codex.loading} onChange={(event) => selectModel(event.target.value)}>
              {!selectedModel && <option value={settings.model}>{settings.model}</option>}
              {codex.models.map((model) => <option key={model.id} value={model.model}>{model.displayName}</option>)}
            </select>
          </label>
          <label className="settings-row">
            <span>推理强度</span>
            <select value={settings.effort} disabled={codex.loading} onChange={(event) => onChange({ ...settings, effort: event.target.value })}>
              {efforts.map((effort) => <option key={effort} value={effort}>{effort}</option>)}
            </select>
          </label>
        </div>
        <label className="title-prompt-field">
          <span>开发者提示词</span>
          <textarea value={promptDraft} onChange={(event) => setPromptDraft(event.target.value)} spellCheck={false} />
        </label>
        <div className="title-prompt-actions">
          <button type="button" onClick={() => { setPromptDraft(DEFAULT_THREAD_TITLE_GENERATION.prompt); onChange({ ...settings, prompt: DEFAULT_THREAD_TITLE_GENERATION.prompt }) }}>恢复默认</button>
          <button type="button" className="primary" disabled={!promptDraft.trim() || promptDraft === settings.prompt} onClick={() => onChange({ ...settings, prompt: promptDraft.trim() })}>保存提示词</button>
        </div>
      </section>
    </div>
  )
}

function RecapSettings({ codex, settings, onChange }: {
  codex: ReturnType<typeof useCodexCore>
  settings: RecapGenerationSettings
  onChange: (settings: RecapGenerationSettings) => void
}) {
  const [promptDraft, setPromptDraft] = useState(settings.prompt)
  const selectedModel = codex.models.find((model) => model.model === settings.model) ?? null
  const efforts = selectedModel?.supportedReasoningEfforts.map((option) => option.reasoningEffort) ?? [settings.effort]

  useEffect(() => setPromptDraft(settings.prompt), [settings.prompt])

  const selectModel = (modelId: string) => {
    const model = codex.models.find((candidate) => candidate.model === modelId)
    const effort = model?.supportedReasoningEfforts.some((option) => option.reasoningEffort === settings.effort)
      ? settings.effort
      : model?.defaultReasoningEffort ?? settings.effort
    onChange({ ...settings, model: modelId, effort })
  }

  return (
    <div className="settings-section codex-settings">
      <section className="codex-setting-card">
        <div className="settings-section-title"><Sparkles size={17} /><div><h3>会话回顾</h3><p>窗口失焦一段时间后，用独立的只读临时会话为当前会话生成一句进度摘要。</p></div></div>
        <div className="settings-row-list">
          <label className="settings-row">
            <span>模型</span>
            <select value={settings.model} disabled={codex.loading} onChange={(event) => selectModel(event.target.value)}>
              {!selectedModel && <option value={settings.model}>{settings.model}</option>}
              {codex.models.map((model) => <option key={model.id} value={model.model}>{model.displayName}</option>)}
            </select>
          </label>
          <label className="settings-row">
            <span>推理强度</span>
            <select value={settings.effort} disabled={codex.loading} onChange={(event) => onChange({ ...settings, effort: event.target.value })}>
              {efforts.map((effort) => <option key={effort} value={effort}>{effort}</option>)}
            </select>
          </label>
        </div>
        <label className="title-prompt-field">
          <span>开发者提示词</span>
          <textarea value={promptDraft} onChange={(event) => setPromptDraft(event.target.value)} spellCheck={false} />
        </label>
        <div className="title-prompt-actions">
          <button type="button" onClick={() => { setPromptDraft(DEFAULT_RECAP_GENERATION.prompt); onChange({ ...settings, prompt: DEFAULT_RECAP_GENERATION.prompt }) }}>恢复默认</button>
          <button type="button" className="primary" disabled={!promptDraft.trim() || promptDraft === settings.prompt} onClick={() => onChange({ ...settings, prompt: promptDraft.trim() })}>保存提示词</button>
        </div>
      </section>
    </div>
  )
}

function HandoverSettings() {
  const [promptDraft, setPromptDraft] = useState('')
  const [templateDraft, setTemplateDraft] = useState('')
  const [savedPrompt, setSavedPrompt] = useState('')
  const [savedTemplate, setSavedTemplate] = useState('')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  useSettingsReload('handover', async () => ({
    prompt: await runtime.readHandoverTemplate(HANDOVER_PROMPT_FILE_NAME, DEFAULT_HANDOVER_PROMPT),
    template: await runtime.readHandoverTemplate(HANDOVER_TEMPLATE_FILE_NAME, DEFAULT_HANDOVER_TEMPLATE),
  }), ({ prompt, template }) => {
    setPromptDraft(prompt); setSavedPrompt(prompt); setTemplateDraft(template); setSavedTemplate(template)
    setNotice('交接设置已更新。'); setLoadError(null)
  }, error => setLoadError(String(error)))

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const [prompt, template] = await Promise.all([
          runtime.readHandoverTemplate(HANDOVER_PROMPT_FILE_NAME, DEFAULT_HANDOVER_PROMPT),
          runtime.readHandoverTemplate(HANDOVER_TEMPLATE_FILE_NAME, DEFAULT_HANDOVER_TEMPLATE),
        ])
        if (cancelled) return
        setPromptDraft(prompt)
        setSavedPrompt(prompt)
        setTemplateDraft(template)
        setSavedTemplate(template)
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error))
      }
    })()
    return () => { cancelled = true }
  }, [])

  const persist = async (fileName: string, content: string, apply: (value: string) => void, label: string) => {
    setNotice(null)
    try {
      await runtime.writeHandoverTemplate(fileName, content)
      apply(content)
      setNotice(`${label}已保存。`)
    } catch (error) {
      setNotice(`保存失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return (
    <div className="settings-section codex-settings">
      <section className="codex-setting-card">
        <div className="settings-section-title"><MessageSquareText size={17} /><div><h3>交接（handover）</h3><p>编辑 /handover 命令使用的总结指令与文档模板。文件保存在 ~/.codex-harness/templates/，可直接用编辑器修改。</p></div></div>
        {loadError && <p className="settings-error">加载模板失败：{loadError}</p>}
        <label className="title-prompt-field">
          <span>总结指令（发给主 Agent）</span>
          <textarea value={promptDraft} onChange={(event) => setPromptDraft(event.target.value)} spellCheck={false} rows={10} />
        </label>
        <div className="title-prompt-actions">
          <button type="button" onClick={() => void persist(HANDOVER_PROMPT_FILE_NAME, DEFAULT_HANDOVER_PROMPT, (value) => { setPromptDraft(value); setSavedPrompt(value) }, '总结指令')}>恢复默认</button>
          <button type="button" className="primary" disabled={!promptDraft.trim() || promptDraft === savedPrompt} onClick={() => void persist(HANDOVER_PROMPT_FILE_NAME, promptDraft, setSavedPrompt, '总结指令')}>保存</button>
        </div>
        <label className="title-prompt-field">
          <span>文档模板（含 {'{{占位符}}'}）</span>
          <textarea value={templateDraft} onChange={(event) => setTemplateDraft(event.target.value)} spellCheck={false} rows={12} />
        </label>
        <div className="title-prompt-actions">
          <button type="button" onClick={() => void persist(HANDOVER_TEMPLATE_FILE_NAME, DEFAULT_HANDOVER_TEMPLATE, (value) => { setTemplateDraft(value); setSavedTemplate(value) }, '文档模板')}>恢复默认</button>
          <button type="button" className="primary" disabled={!templateDraft.trim() || templateDraft === savedTemplate} onClick={() => void persist(HANDOVER_TEMPLATE_FILE_NAME, templateDraft, setSavedTemplate, '文档模板')}>保存</button>
        </div>
        {notice && <p className="settings-note">{notice}</p>}
      </section>
    </div>
  )
}

export function SettingsVersions({
  versions,
  loading,
  error,
  onRefresh,
  diagnosticsError,
  updateStatus,
  onOpenDiagnostics,
}: {
  versions: RuntimeVersions | null
  loading: boolean
  error: string | null
  onRefresh: () => void
  diagnosticsError: string | null
  updateStatus: ReturnType<typeof useCodexUpdate>['status']
  onOpenDiagnostics: () => void
}) {
  const entries = [
    ['Harness', versions?.harness ?? null],
    ['App Server', versions?.appServer ?? null],
    ['Codex CLI', versions?.codexCli ?? null],
  ] as const

  return (
    <footer className="settings-versions" aria-label="版本信息">
      <div className="settings-versions-copy">
        <dl className="settings-version-list" title={error ?? undefined}>
          {entries.map(([label, version]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd className={version ? undefined : 'unavailable'}>{version ? `v${version}` : loading ? '读取中…' : '未检测到'}</dd>
            </div>
          ))}
        </dl>
        {updateStatus?.updateAvailable && <span className="settings-update-status" role="status">（有新版本）</span>}
      </div>
      <div className="settings-versions-actions">
        <button
          className="settings-open-logs"
          type="button"
          title={diagnosticsError ? `无法打开日志目录：${diagnosticsError}` : '打开诊断日志目录'}
          onClick={onOpenDiagnostics}
        >
          <FolderOpen size={15} />日志
        </button>
        <button
          className="settings-versions-refresh"
          type="button"
          title={error ?? updateStatus?.checkError ?? '刷新版本并检查 Codex 更新（忽略冷却期）'}
          aria-label="刷新版本并检查更新"
          onClick={onRefresh}
          disabled={loading}
        >
          {loading ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}
        </button>
      </div>
    </footer>
  )
}

function CodexProviderStatus({ onRestore }: { onRestore?: () => Promise<void> }) {
  const { records } = useSyncExternalStore(notifications.subscribe, notifications.snapshot)
  const [saving, setSaving] = useState(false)
  const current = records.filter(record =>
    !record.resolved && record.source === 'Codex 配置' && record.id !== 'codex-provider:restored')
  const provider = current.find(record => record.id === 'codex-provider:restore-error') ??
    current.find(record => record.id === 'codex-provider:custom') ?? current[0]
  if (!provider) return null
  return <div className="settings-section codex-settings">
    <section className="codex-setting-card">
      <h3>{provider.title}</h3><p>{provider.message}</p>
      {provider.actions?.some(action => action.kind === 'codex-provider-restore') && onRestore &&
        <button type="button" disabled={saving} onClick={() => {
          setSaving(true)
          void onRestore().finally(() => setSaving(false))
        }}>改回 OpenAI</button>}
    </section>
  </div>
}

export function ModelsSettings({ codex, claudeModels }: { codex: ReturnType<typeof useCodexCore>; claudeModels: ClaudeModel[] }) {
  const selectedModel = codex.models.find((model) => model.model === codex.defaults.model) ?? codex.models[0] ?? null
  const fastTier = fastServiceTier(selectedModel)
  const speedValue = fastTier?.id === codex.defaults.serviceTier ? fastTier.id : 'default'

  return (
    <div className="settings-section codex-settings">
      <section className="codex-setting-card">
        <div className="settings-section-title"><BrainCircuit size={17} /><div><h3>Codex 默认模型</h3><p>用于新会话；单个会话可在输入框中覆盖。</p></div></div>
        <div className="settings-row-list">
          <label className="settings-row"><span>模型</span><select value={codex.defaults.model} disabled={codex.loading || codex.models.length === 0} onChange={(event) => void codex.updateDefault('model', event.target.value)}>{codex.models.map((model) => <option key={model.id} value={model.model}>{model.displayName}</option>)}</select></label>
          <label className="settings-row"><span>推理强度</span><select value={codex.defaults.effort} disabled={codex.loading || !selectedModel} onChange={(event) => void codex.updateDefault('model_reasoning_effort', event.target.value)}>{(selectedModel?.supportedReasoningEfforts ?? []).map((option) => <option key={option.reasoningEffort} value={option.reasoningEffort}>{option.reasoningEffort}</option>)}</select></label>
          <label className="settings-row"><span>覆盖 Radar 自动选择<small>勾选后，新会话保留上述默认模型和推理强度；仍可在 Radar 中手动选择。</small></span><input type="checkbox" checked={codex.overrideRadarModel === true} disabled={codex.loading || codex.overrideRadarModel === null || codex.savingRadarOverride} onChange={(event) => void codex.updateRadarOverride(event.target.checked)} /></label>
          <label className="settings-row"><span>默认速度</span><select value={speedValue} disabled={codex.loading || !fastTier} title={fastTier ? fastServiceTierTooltip(fastTier) : '当前模型不支持 Fast'} onChange={(event) => void codex.updateDefault('service_tier', event.target.value)}><option value="default">Standard</option>{fastTier && <option value={fastTier.id}>Fast</option>}</select></label>
          <label className="settings-row"><span>审批模式</span><select value={codex.defaults.approvalPolicy} disabled={codex.loading} onChange={(event) => void codex.updateDefault('approval_policy', event.target.value)}><option value="on-request">On request</option><option value="untrusted">Untrusted</option><option value="never">Never</option></select></label>
        </div>
      </section>
      <ClaudeDefaultModelSettings models={claudeModels} />
      {codex.error && <div className="plugin-settings-error">{codex.error}</div>}
    </div>
  )
}

function SkillsSettings({ workspaceRoot }: { workspaceRoot: string | null }) {
  const [skills, setSkills] = useState<CodexSkill[]>([])
  const [scanErrors, setScanErrors] = useState<Array<{ path: string; message: string }>>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const loadSkills = useCallback(async (forceReload = false) => {
    setLoading(true)
    setError(null)
    setScanErrors([])
    try {
      if (!workspaceRoot) {
        setSkills([])
        return
      }
      const skillResult = await appServer.listSkills(workspaceRoot, forceReload)
      setSkills(skillResult.data.flatMap((entry) => entry.skills))
      setScanErrors(skillResult.data.flatMap((entry) => entry.errors ?? []))
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError))
    } finally {
      setLoading(false)
    }
  }, [workspaceRoot])

  useEffect(() => { void loadSkills() }, [loadSkills])

  const toggleSkill = async (skill: CodexSkill) => {
    setError(null)
    try {
      await appServer.setSkillEnabled(skill.path, !skill.enabled)
      await loadSkills(true)
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError))
    }
  }

  return (
    <div className="settings-section codex-settings">
      <section className="codex-setting-card">
        <div className="settings-section-title"><Sparkles size={17} /><div><h3>已发现技能</h3><p>{workspaceRoot ? <>Codex 基于目录 <code className="codex-scan-path">{workspaceRoot}</code> 发现 {skills.length} 个有效技能</> : '选择一个目录上下文后查看可用技能。'}</p></div><button type="button" className="codex-refresh-button" disabled={loading || !workspaceRoot} onClick={() => void loadSkills(true)}><RefreshCw size={14} /></button></div>
        <div className="codex-inventory-list">
          {skills.map((skill) => <div className="codex-inventory-row" key={skill.path}><div><div className="codex-inventory-name"><strong>{skill.name}</strong><span>{skillSource(skill)}</span></div><small>{skill.description || skill.path}</small></div><button type="button" className={`codex-runtime-status codex-skill-status ${skill.enabled ? 'connected' : 'disabled'}`} onClick={() => void toggleSkill(skill)}><Power size={11} />{skill.enabled ? '已启用' : '已停用'}</button></div>)}
          {!loading && workspaceRoot && skills.length === 0 && <div className="codex-empty">这个目录上下文中没有发现技能。</div>}
        </div>
      </section>
      {scanErrors.map((scanError) => <div key={`${scanError.path}:${scanError.message}`} className="plugin-settings-error"><strong>{scanError.path}</strong><br />{scanError.message}</div>)}
      {error && <div className="plugin-settings-error">{error}</div>}
    </div>
  )
}

function McpSettings({ codex }: { codex: ReturnType<typeof useCodexCore> }) {
  const attentionCount = codex.mcpServers.filter((server) => {
    const enabled = codex.config.mcp_servers?.[server.name]?.enabled !== false
    return enabled && mcpNeedsAttention(server.runtimeStatus)
  }).length
  return (
    <div className="settings-section codex-settings">
      <section className="codex-setting-card">
        <div className="settings-section-title"><Server size={17} /><div><h3>已配置服务</h3><p>{attentionCount > 0 ? `${attentionCount} 个 MCP 服务需要处理。` : '显示 Codex 全局配置中的 MCP 服务及运行状态。'}</p></div><button type="button" className="codex-refresh-button" disabled={codex.mcpLoading} onClick={() => void codex.reloadMcp()}><RefreshCw size={14} /></button></div>
        <div className="codex-inventory-list">
          {codex.mcpServers.map((server) => {
            const toolCount = Object.keys(server.tools ?? {}).length
            const enabled = codex.config.mcp_servers?.[server.name]?.enabled !== false
            const status = enabled ? server.runtimeStatus ?? 'notStarted' : 'disabled'
            const detail = `${toolCount} 个工具${server.pluginId ? ` · 插件：${server.pluginId}` : ''}${server.startupError ? ` · ${server.startupError}` : ''}`
            return <div className="codex-inventory-row" key={server.name}><div><strong>{server.name}</strong><small title={server.startupError ?? undefined}>{detail}</small></div><span className={`codex-runtime-status ${status}`}>{mcpStatusLabel(status)}</span></div>
          })}
          {!codex.mcpLoading && codex.mcpServers.length === 0 && <div className="codex-empty">没有配置 MCP 服务。</div>}
        </div>
      </section>
      {codex.mcpError && <div className="plugin-settings-error">{codex.mcpError}</div>}
    </div>
  )
}

function skillSource(skill: CodexSkill): string {
  if (skill.pluginId) return `插件 · ${skill.pluginId}`
  if (skill.scope === 'repo') return '仓库'
  if (skill.scope === 'user') return '用户'
  if (skill.scope === 'system') return '系统'
  if (skill.scope === 'admin') return '管理员'
  return skill.scope
}

function ConversationStatsSettings({ preferences, data, onChange }: {
  preferences: ConversationStatsPreferences
  data: ConversationStatsData
  onChange: (preferences: ConversationStatsPreferences) => void
}) {
  const [draggedId, setDraggedId] = useState<ConversationStatId | null>(null)

  const toggle = (id: ConversationStatId) => {
    onChange({ items: preferences.items.map((item) => item.id === id ? { ...item, visible: !item.visible } : item) })
  }

  const move = (id: ConversationStatId, offset: -1 | 1) => {
    const index = preferences.items.findIndex((item) => item.id === id)
    const target = index + offset
    if (index < 0 || target < 0 || target >= preferences.items.length) return
    const items = [...preferences.items]
    ;[items[index], items[target]] = [items[target], items[index]]
    onChange({ items })
  }

  const dropBefore = (targetId: ConversationStatId) => {
    if (!draggedId || draggedId === targetId) return
    const items = preferences.items.filter((item) => item.id !== draggedId)
    const target = items.findIndex((item) => item.id === targetId)
    const dragged = preferences.items.find((item) => item.id === draggedId)
    if (!dragged || target < 0) return
    items.splice(target, 0, dragged)
    onChange({ items })
  }

  return (
    <div className="settings-section conversation-stats-settings">
      <section className="stats-preview-card">
        <div className="settings-section-title"><Activity size={17} /><div><h3>实时样例</h3><p>按当前选中会话的真实数据渲染；暂无数据的项目不会占位。</p></div></div>
        <div className="stats-preview-surface">
          <div className="stats-preview-input">给 Codex 发送消息</div>
          <ConversationStats {...data} preferences={preferences} emptyLabel="当前会话暂无可展示的信息" />
        </div>
      </section>

      <section className="stats-fields-card">
        <div className="stats-fields-heading">
          <div><h3>展示项目</h3><p>拖动整行调整位置，也可以使用上移、下移按钮。</p></div>
          <span>{preferences.items.filter((item) => item.visible).length} / {preferences.items.length} 显示</span>
        </div>
        <div className="stats-table-wrap">
          <table className="stats-settings-table">
            <thead><tr><th>显示</th><th>名称</th><th>中文含义</th><th>操作</th></tr></thead>
            <tbody>
              {preferences.items.map((item, index) => {
                const definition = conversationStatDefinition(item.id)
                return (
                  <tr
                    key={item.id}
                    draggable
                    className={draggedId === item.id ? 'dragging' : undefined}
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = 'move'
                      event.dataTransfer.setData('text/plain', item.id)
                      setDraggedId(item.id)
                    }}
                    onDragEnd={() => setDraggedId(null)}
                    onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move' }}
                    onDrop={(event) => { event.preventDefault(); dropBefore(item.id); setDraggedId(null) }}
                  >
                    <td><input type="checkbox" checked={item.visible} onChange={() => toggle(item.id)} aria-label={`显示${definition.name}`} /></td>
                    <td><span className="stats-field-name"><GripVertical size={14} aria-hidden /><strong>{definition.name}</strong></span></td>
                    <td>{definition.description}</td>
                    <td>
                      <span className="stats-row-actions">
                        <button type="button" disabled={index === 0} onClick={() => move(item.id, -1)} title="上移" aria-label={`上移${definition.name}`}><ArrowUp size={14} /></button>
                        <button type="button" disabled={index === preferences.items.length - 1} onClick={() => move(item.id, 1)} title="下移" aria-label={`下移${definition.name}`}><ArrowDown size={14} /></button>
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}

function AppearanceSettings({ sidebarUnpinnedCount, onSidebarUnpinnedCount, theme, fontSizes, onTheme, onFontSize, onResetFontSizes }: {
  sidebarUnpinnedCount: number
  onSidebarUnpinnedCount: (count: number) => void
  theme: Theme
  fontSizes: FontSizePreferences
  onTheme: (theme: Theme) => void
  onFontSize: (area: FontSizeArea, fontSize: FontSize) => void
  onResetFontSizes: () => void
}) {
  const canReset = fontSizeAreas.some(({ area }) => fontSizes[area] !== DEFAULT_FONT_SIZES[area])

  return (
    <div className="settings-section settings-stack">
      <section className="settings-preference-block" aria-labelledby="theme-title">
        <div className="settings-section-title">
          <Palette size={17} />
          <div><h3 id="theme-title">主题</h3><p>切换 Harness 的界面配色。</p></div>
        </div>
        <div className="theme-options" role="radiogroup" aria-label="主题">
          <button type="button" role="radio" aria-checked={theme === 'light'} className={theme === 'light' ? 'selected' : ''} onClick={() => onTheme('light')}>
            <span className="theme-preview light"><Sun size={16} /></span><span><strong>浅色</strong><small>明亮、清晰</small></span>
          </button>
          <button type="button" role="radio" aria-checked={theme === 'dark'} className={theme === 'dark' ? 'selected' : ''} onClick={() => onTheme('dark')}>
            <span className="theme-preview dark"><Moon size={16} /></span><span><strong>深色</strong><small>低光环境</small></span>
          </button>
        </div>
      </section>
      <section className="settings-preference-block" aria-labelledby="sidebar-threads-title">
        <div className="settings-section-title">
          <div><h3 id="sidebar-threads-title">侧边栏会话</h3><p>每组默认显示 5 个会话，并显示全部置顶会话；置顶之外至少显示指定数量的非置顶会话。</p></div>
        </div>
        <label className="settings-row">
          <span>至少显示的非置顶会话数</span>
          <input type="number" min={0} step={1} value={sidebarUnpinnedCount} onChange={(event) => {
            if (event.target.value !== '' && event.target.validity.valid) onSidebarUnpinnedCount(event.target.valueAsNumber)
          }} />
        </label>
        <p className="settings-note">默认 1，设为 0 可恢复原来的显示规则。此设置不影响归档。</p>
      </section>
      <section className="settings-preference-block" aria-labelledby="font-size-title">
        <div className="settings-section-title">
          <Type size={17} />
          <h3 id="font-size-title">字体大小</h3>
        </div>
        <div className="settings-row-list">
          {fontSizeAreas.map(({ area, label }) => (
            <div key={area} className="settings-row">
              <span>{label}</span>
              <FontSizeStepper label={label} value={fontSizes[area]} onChange={(value) => onFontSize(area, value)} />
            </div>
          ))}
          <div className="settings-row settings-reset-row">
            <span>全部字号</span>
            <button type="button" onClick={onResetFontSizes} disabled={!canReset}>恢复默认</button>
          </div>
        </div>
      </section>
    </div>
  )
}

function KeyboardSettings({ sendShortcut, followUpMode, actionShortcuts, onSendShortcut, onFollowUpMode, onActionShortcut, onResetActionShortcuts }: {
  sendShortcut: SendShortcut
  followUpMode: FollowUpMode
  actionShortcuts: HarnessActionShortcuts
  onSendShortcut: (shortcut: SendShortcut) => void
  onFollowUpMode: (mode: FollowUpMode) => void
  onActionShortcut: (actionId: HarnessActionId, shortcut: string) => void
  onResetActionShortcuts: () => void
}) {
  return (
    <div className="settings-stack keyboard-settings">
      <section className="settings-section" aria-labelledby="action-shortcut-title">
        <div className="settings-section-title">
          <Keyboard size={17} />
          <div><h3 id="action-shortcut-title">应用操作</h3><p>点击快捷键后直接按下新的组合键；数字会话按侧栏当前可见顺序切换，数字标签按当前标签栏顺序切换。</p></div>
        </div>
        <div className="settings-row-list">
          {harnessActionDefinitions.map((action) => (
            <ShortcutRecorder key={action.id} action={action} shortcuts={actionShortcuts} onChange={onActionShortcut} />
          ))}
          <div className="settings-row settings-reset-row"><span>全部应用快捷键</span><button type="button" onClick={onResetActionShortcuts}>恢复默认</button></div>
        </div>
      </section>
      <section className="settings-section" aria-labelledby="send-shortcut-title">
        <div className="settings-section-title">
          <Keyboard size={17} />
          <div><h3 id="send-shortcut-title">输入与发送</h3><p>设置发送快捷键和 Codex 运行时处理后续消息的默认方式。</p></div>
        </div>
        <div className="settings-row-list">
          <label className="settings-row">
            <span>发送快捷键</span>
            <select value={sendShortcut} onChange={(event) => onSendShortcut(event.target.value as SendShortcut)}>
              <option value="mod-enter">⌘ / Ctrl + Enter</option>
              <option value="enter">Enter</option>
            </select>
          </label>
          <label className="settings-row">
            <span>后续消息默认行为</span>
            <select value={followUpMode} onChange={(event) => onFollowUpMode(event.target.value as FollowUpMode)}>
              <option value="queue">排队</option>
              <option value="interject">插话</option>
            </select>
          </label>
          <div className="settings-shortcut-note">{sendShortcut === 'enter' ? 'Shift + Enter 换行' : 'Enter 换行'}</div>
        </div>
      </section>
    </div>
  )
}

function ShortcutRecorder({ action, shortcuts, onChange }: {
  action: { id: HarnessActionId; label: string }
  shortcuts: HarnessActionShortcuts
  onChange: (actionId: HarnessActionId, shortcut: string) => void
}) {
  const [recording, setRecording] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <div className="settings-row shortcut-setting-row">
      <span>{action.label}{error && <small>{error}</small>}</span>
      <button
        type="button"
        className={recording ? 'recording' : ''}
        onClick={() => { setRecording(true); setError(null) }}
        onBlur={() => setRecording(false)}
        onKeyDown={(event) => {
          if (!recording) return
          event.preventDefault()
          event.stopPropagation()
          const shortcut = shortcutFromEvent(event)
          if (!shortcut) {
            setError('请使用组合键、功能键或 Esc')
            return
          }
          const conflict = conflictingAction(shortcuts, action.id, shortcut)
          if (conflict) {
            const label = harnessActionDefinitions.find(({ id }) => id === conflict)?.label ?? conflict
            setError(`与“${label}”冲突`)
            return
          }
          onChange(action.id, shortcut)
          setRecording(false)
          setError(null)
        }}
      >
        {recording ? '请按快捷键…' : formatShortcut(shortcuts[action.id])}
      </button>
    </div>
  )
}

function FontSizeStepper({ label, value, onChange }: { label: string; value: FontSize; onChange: (value: FontSize) => void }) {
  return (
    <div className="font-size-stepper">
      <button type="button" onClick={() => onChange(value - 1)} disabled={value <= MIN_FONT_SIZE} aria-label={`减小${label}字号`}><Minus size={16} /></button>
      <output aria-label={`${label}字号`}>{value} px</output>
      <button type="button" onClick={() => onChange(value + 1)} disabled={value >= MAX_FONT_SIZE} aria-label={`增大${label}字号`}><Plus size={16} /></button>
    </div>
  )
}

function PluginSettings({ workspaces, threads, selectedThreadId, models, onOpenSettings, onClose }: PluginSettingsDialogProps) {
  const plugins = usePluginHost()
  const [selectedPluginId, setSelectedPluginId] = useState(() => plugins.definitions[0]?.manifest.id ?? '')
  const [selectedInstanceId, setSelectedInstanceId] = useState<string | null>(null)
  const selectedDefinition = plugins.definitions.find((definition) => definition.manifest.id === selectedPluginId) ?? plugins.definitions[0] ?? null
  const selectedInstances = selectedDefinition
    ? plugins.instances.filter((instance) => instance.pluginId === selectedDefinition.manifest.id)
    : []
  const selectedInstance = selectedInstances.find((instance) => instance.instanceId === selectedInstanceId) ?? selectedInstances[0] ?? null

  useEffect(() => {
    if (!selectedDefinition) return
    if (selectedDefinition.manifest.id !== selectedPluginId) setSelectedPluginId(selectedDefinition.manifest.id)
    if (selectedInstance?.instanceId !== selectedInstanceId) setSelectedInstanceId(selectedInstance?.instanceId ?? null)
  }, [selectedDefinition, selectedInstance, selectedInstanceId, selectedPluginId])

  const selectDefinition = (definition: HarnessPlugin) => {
    const firstInstance = plugins.instances.find((instance) => instance.pluginId === definition.manifest.id)
    setSelectedPluginId(definition.manifest.id)
    setSelectedInstanceId(firstInstance?.instanceId ?? null)
  }

  return (
    <section className="plugin-settings" aria-label="Harness 插件">
      <aside className="plugin-catalog">
        <button type="button" className="settings-nav-brand settings-surface-switch plugin-surface-switch" onClick={onOpenSettings} title="切换到设置">
          <span className="settings-kicker">HARNESS</span>
          <h2>插件</h2>
        </button>
        <div className="plugin-catalog-intro">
          <span>插件 <em>{plugins.definitions.length}</em></span>
        </div>
        <nav className="plugin-catalog-list" aria-label="插件列表">
          {plugins.loading ? <div className="plugin-settings-empty">正在读取插件实例…</div> : plugins.definitions.map((definition) => (
            <PluginDefinitionNav
              key={definition.manifest.id}
              definition={definition}
              instances={plugins.instances.filter((instance) => instance.pluginId === definition.manifest.id)}
              selected={definition.manifest.id === selectedDefinition?.manifest.id}
              selectedInstanceId={selectedInstance?.instanceId ?? null}
              workspaces={workspaces}
              threads={threads}
              selectedThreadId={selectedThreadId}
              onSelectDefinition={() => selectDefinition(definition)}
              onSelectInstance={(instanceId) => {
                setSelectedPluginId(definition.manifest.id)
                setSelectedInstanceId(instanceId)
              }}
            />
          ))}
        </nav>
      </aside>
      <div className="plugin-dialog-panel">
        <header className="settings-panel-head">
          <div><span className="settings-kicker">EXTENSIONS</span><h2 id="plugin-settings-title">插件配置</h2></div>
          <button type="button" className="settings-close" onClick={onClose} aria-label="关闭插件"><X size={18} /></button>
        </header>
        <div className="plugin-detail-scroll">
          {plugins.error && <div className="plugin-settings-error">{plugins.error}</div>}
          {!plugins.loading && selectedDefinition && selectedInstance ? (
            <PluginInstanceDetail
              definition={selectedDefinition}
              instance={selectedInstance}
              workspaces={workspaces}
              threads={threads}
              selectedThreadId={selectedThreadId}
              models={models}
            />
          ) : !plugins.loading && selectedDefinition ? (
            <div className="plugin-detail-empty"><Blocks size={20} /><strong>{selectedDefinition.manifest.name}</strong><p>暂无实例，点击 + 新增。</p></div>
          ) : null}
        </div>
      </div>
    </section>
  )
}

function PluginDefinitionNav({ definition, instances, selected, selectedInstanceId, workspaces, threads, selectedThreadId, onSelectDefinition, onSelectInstance }: {
  definition: HarnessPlugin
  instances: PluginInstanceRecord[]
  selected: boolean
  selectedInstanceId: string | null
  workspaces: Workspace[]
  threads: Thread[]
  selectedThreadId: string | null
  onSelectDefinition(): void
  onSelectInstance(instanceId: string): void
}) {
  const plugins = usePluginHost()
  const availableScope = useMemo(
    () => nextAvailableScope(definition, instances, workspaces, threads, selectedThreadId),
    [definition, instances, selectedThreadId, threads, workspaces],
  )
  const selectedInstance = selected
    ? instances.find((instance) => instance.instanceId === selectedInstanceId) ?? null
    : null

  const addInstance = async () => {
    if (!availableScope) return
    const now = Date.now()
    const instance: PluginInstanceRecord = {
      instanceId: crypto.randomUUID(),
      pluginId: definition.manifest.id,
      scope: availableScope,
      enabled: true,
      config: definition.createInstanceConfig?.() ?? {},
      createdAt: now,
      updatedAt: now,
    }
    await plugins.upsertInstance(instance)
    onSelectInstance(instance.instanceId)
  }

  const removeSelectedInstance = async () => {
    if (!selectedInstance) return
    await plugins.deleteInstance(selectedInstance.instanceId)
  }

  return (
    <div className={`plugin-nav-group ${selected ? 'selected' : ''}`}>
      <div className="plugin-nav-heading">
        <button type="button" onClick={onSelectDefinition}>
          <span className="plugin-nav-mark"><Blocks size={14} /></span>
          <span title={definition.manifest.description}><strong>{definition.manifest.name}</strong><small>{instances.length} 个实例</small></span>
        </button>
        <div className="plugin-nav-actions">
          <button type="button" className="plugin-nav-add" disabled={!availableScope} onClick={() => void addInstance().catch(() => undefined)} title={availableScope ? '新增插件实例' : '没有可用的新归属'} aria-label={`新增 ${definition.manifest.name} 实例`}><Plus size={14} /></button>
          <button type="button" className="plugin-nav-remove" disabled={!selectedInstance} onClick={() => void removeSelectedInstance().catch(() => undefined)} title={selectedInstance ? '删除当前插件实例' : '请选择要删除的实例'} aria-label={`删除 ${definition.manifest.name} 当前实例`}><Minus size={14} /></button>
        </div>
      </div>
      {instances.length > 0 && <div className="plugin-nav-instances">
        {instances.map((instance) => (
          <button key={instance.instanceId} type="button" className={instance.instanceId === selectedInstanceId ? 'selected' : ''} aria-current={instance.instanceId === selectedInstanceId ? 'page' : undefined} onClick={() => onSelectInstance(instance.instanceId)}>
            <span className={`plugin-status-dot ${plugins.status(instance.instanceId).phase}`} />
            <span>{instanceSummary(definition, instance, workspaces, threads)}</span>
          </button>
        ))}
      </div>}
    </div>
  )
}

function PluginInstanceDetail({ definition, instance, workspaces, threads, selectedThreadId, models }: {
  definition: HarnessPlugin
  instance: PluginInstanceRecord
  workspaces: Workspace[]
  threads: Thread[]
  selectedThreadId: string | null
  models: ReturnType<typeof useCodexCore>['models']
}) {
  const plugins = usePluginHost()
  const status = plugins.status(instance.instanceId)
  const Settings = definition.settings
  const persist = (next: PluginInstanceRecord) => plugins.upsertInstance(next).catch(() => undefined)
  const updateScopeKind = (kind: PluginScopeKind) => {
    const scope = scopeForKind(kind, workspaces, threads, selectedThreadId)
    if (scope) void persist({ ...instance, scope, updatedAt: Date.now() })
  }
  const updateOwner = (owner: string) => {
    const scope: PluginScope = instance.scope.kind === 'workspace'
      ? { kind: 'workspace', workspaceRoot: owner }
      : { kind: 'thread', threadId: owner }
    void persist({ ...instance, scope, updatedAt: Date.now() })
  }

  return (
    <article className="plugin-instance-detail">
      <header className="plugin-detail-head">
        <div>
          <div className="plugin-detail-title"><h3>{definition.manifest.name}</h3><span className="plugin-field-help" title={definition.manifest.description} aria-label="插件说明"><CircleHelp size={15} /></span></div>
          <div className="plugin-detail-status"><span className={`plugin-status ${status.phase}`}><span />{statusLabel(status.phase)}</span></div>
        </div>
        <div className="plugin-instance-actions">
          <button type="button" className={instance.enabled ? 'enabled' : 'disabled'} onClick={() => void persist({ ...instance, enabled: !instance.enabled, updatedAt: Date.now() })} title={instance.enabled ? '停用当前实例' : '启动当前实例'}>
            <Power size={13} />{instance.enabled ? '已启动' : '未启动'}
          </button>
        </div>
      </header>

      <div className="plugin-detail-form">
        <label className="plugin-setting-row">
          <span>归属 <i className="plugin-field-help" title="全局实例始终可用；Workspace 和 Thread 实例只在对应范围内显示。"><CircleHelp size={13} /></i></span>
          <select value={instance.scope.kind} onChange={(event) => updateScopeKind(event.target.value as PluginScopeKind)}>
            {definition.manifest.supportedScopes.map((kind) => (
              <option key={kind} value={kind} disabled={!scopeForKind(kind, workspaces, threads, selectedThreadId)}>{scopeKindLabel(kind)}</option>
            ))}
          </select>
        </label>
        {instance.scope.kind === 'workspace' && (
          <label className="plugin-setting-row">
            <span>Workspace</span>
            <select value={instance.scope.workspaceRoot} onChange={(event) => updateOwner(event.target.value)}>
              {workspaces.map((workspace) => <option key={workspace.root} value={workspace.root}>{workspace.name}</option>)}
            </select>
          </label>
        )}
        {instance.scope.kind === 'thread' && (
          <label className="plugin-setting-row">
            <span>Thread</span>
            <select value={instance.scope.threadId} onChange={(event) => updateOwner(event.target.value)}>
              {threads.map((thread) => <option key={thread.id} value={thread.id}>{threadTitle(thread)}</option>)}
            </select>
          </label>
        )}

        {status.phase === 'failed' && <div className="plugin-instance-error">{status.error}</div>}
        {Settings ? (
          <Settings instance={instance} models={models} saveConfig={(config) => plugins.upsertInstance({ ...instance, config, updatedAt: Date.now() })} />
        ) : null}
      </div>
    </article>
  )
}

function nextAvailableScope(
  definition: HarnessPlugin,
  instances: PluginInstanceRecord[],
  workspaces: Workspace[],
  threads: Thread[],
  selectedThreadId: string | null,
): PluginScope | null {
  const used = new Set(instances.map((instance) => scopeIdentity(instance.scope)))
  if (definition.manifest.supportedScopes.includes('global') && (definition.allowMultipleInstancesPerScope || !used.has('global'))) return { kind: 'global' }
  if (definition.manifest.supportedScopes.includes('workspace')) {
    const workspace = workspaces.find((candidate) => definition.allowMultipleInstancesPerScope || !used.has(`workspace:${candidate.root}`))
    if (workspace) return { kind: 'workspace', workspaceRoot: workspace.root }
  }
  if (definition.manifest.supportedScopes.includes('thread')) {
    const ordered = selectedThreadId
      ? [...threads].sort((left, right) => Number(right.id === selectedThreadId) - Number(left.id === selectedThreadId))
      : threads
    const thread = ordered.find((candidate) => !used.has(`thread:${candidate.id}`))
    if (thread) return { kind: 'thread', threadId: thread.id }
  }
  return null
}

function instanceSummary(definition: HarnessPlugin, instance: PluginInstanceRecord, workspaces: Workspace[], threads: Thread[]): string {
  const label = definition.instanceLabel?.(instance)
  const scope = scopeSummary(instance.scope, workspaces, threads)
  return label ? `${scope} · ${label}` : scope
}

function scopeForKind(kind: PluginScopeKind, workspaces: Workspace[], threads: Thread[], selectedThreadId: string | null): PluginScope | null {
  if (kind === 'global') return { kind: 'global' }
  if (kind === 'workspace') return workspaces[0] ? { kind: 'workspace', workspaceRoot: workspaces[0].root } : null
  const thread = threads.find((candidate) => candidate.id === selectedThreadId) ?? threads[0]
  return thread ? { kind: 'thread', threadId: thread.id } : null
}

function scopeIdentity(scope: PluginScope): string {
  if (scope.kind === 'workspace') return `workspace:${scope.workspaceRoot}`
  if (scope.kind === 'thread') return `thread:${scope.threadId}`
  return 'global'
}

function scopeKindLabel(kind: PluginScopeKind): string {
  if (kind === 'workspace') return 'Workspace'
  if (kind === 'thread') return 'Thread'
  return '全局'
}

function scopeSummary(scope: PluginScope, workspaces: Workspace[], threads: Thread[]): string {
  if (scope.kind === 'workspace') return workspaces.find((workspace) => workspace.root === scope.workspaceRoot)?.name ?? scope.workspaceRoot
  if (scope.kind === 'thread') {
    const thread = threads.find((candidate) => candidate.id === scope.threadId)
    return thread ? threadTitle(thread) : scope.threadId
  }
  return '全局'
}

function statusLabel(phase: PluginInstanceStatus['phase']): string {
  if (phase === 'active') return '运行中'
  if (phase === 'pending') return '启动中'
  if (phase === 'failed') return '启动失败'
  return '已停止'
}
