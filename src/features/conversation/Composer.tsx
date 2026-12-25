import type { SuperbotModel, SuperbotRunConfig } from '../../core/superbot/types'
import './inputCorrection.css'
import { ComposerSendButton, ComposerTextarea } from './ComposerControls'
import { CorrectionReview } from './CorrectionReview'
import { useInputCorrection } from './useInputCorrection'
import { addReplacement } from '../../core/input-correction/settings'
import type { Correction } from '../../core/input-correction/engine'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, Fragment, type ReactNode } from 'react'
import { ChevronDown, Clock3, FileText, GitFork, Image, NotebookPen, Plus, ShieldOff, SlidersHorizontal, Sparkles, Square, Terminal, X, Zap } from 'lucide-react'
import { findClaudeModel, type ClaudeModel, type ClaudeSessionSettings } from '../../core/claude/types'
import type { ApprovalPolicy, CodexModel, CodexSkill, FollowUpMode, SendShortcut, ThreadCodexSettings, ThreadTokenUsage, UserInput, MessageReference } from '../../core/domain/codex'
import type { ComposerCompletionItem } from '../../extensions/types'
import { runtime } from '../../core/runtime/bridge'
import { appServer, type FuzzyFileSearchResult } from '../../core/runtime/appServerClient'
import {
  absoluteMentionPath,
  activeComposerTrigger,
  clipboardHasImage,
  composerInputs,
  composerSubmission,
  expandCollapsedPastes,
  hasSkillMarker,
  insertCollapsedPaste,
  insertComposerPrompt,
  isSupportedImagePath,
  reconcileCollapsedPastes,
  reconcilePasteEdit,
  reasoningEffortTone,
  replaceComposerTrigger,
  shouldAttachSuggestion,
  shouldCollapsePaste,
  suggestionReplacement,
  titleSourceText,
  type CollapsedPaste,
} from './composerInput'
import { DelayedSendMenu, DelayedSendStatus } from './DelayedSendControls'
import type { DelayedSend } from './useDelayedSend'
import { sameComposerDraft } from './composerDraftStorage'
import { findProjectCard, projectCardLabel } from '../project-doc/projectCard'
import { parseComposerCommand, type ComposerCommand } from './composerCommands'
import { fastServiceTier, fastServiceTierTooltip } from '../codex/serviceTier'
import { isYoloMode, yoloModeSettings } from '../codex/yoloMode'

export interface ComposerProjectCard {
  projectId: string
  name: string
  seq: number | null
  /** 项目背景或绑定后的读取提示。 */
  content: string
}

interface ComposerProps {
  studyLabel?: string
  variant?: 'assistant'
  standaloneAssistant?: boolean
  provider?: 'codex' | 'claude' | 'superbot'
  initialDraft?: ComposerDraft
  consumedDraft?: ComposerDraft
  /** 第 0 轮的项目背景卡意图；非空时 Composer 在输入框第一行维护一张对应折叠卡。 */
  projectCard?: ComposerProjectCard | null
  /** 用户手动删掉项目背景卡时回调（用于解绑）。 */
  onProjectCardDismissed?: () => void
  disabled: boolean
  working: boolean
  foreignActive: boolean
  onTakeOver?: () => void
  takingOver?: boolean
  busy: boolean
  contextUsage: ThreadTokenUsage | null
  workspaceRoot: string | null
  sendShortcut: SendShortcut
  focusRequest: number
  autoFocus?: boolean
  models: CodexModel[]
  settings: ThreadCodexSettings
  claudeModels?: ClaudeModel[]
  claudeSettings?: ClaudeSessionSettings
  superbotAttachments?: boolean
  superbotQueue?: boolean
  superbotSteer?: boolean
  superbotModels?: SuperbotModel[]
  superbotSettings?: SuperbotRunConfig
  onSuperbotSettingsChange?: (settings: SuperbotRunConfig) => void
  rawMode: boolean
  followUpMode: FollowUpMode
  settingsDisabled?: boolean
  onSettingsChange: (patch: Partial<ThreadCodexSettings>) => Promise<void> | void
  onClaudeSettingsChange?: (patch: Partial<ClaudeSessionSettings>) => Promise<void> | void
  onFollowUpModeChange: (mode: FollowUpMode) => void
  relay?: boolean
  threadId?: string
  onMessageAccepted?: (listener: (threadId: string) => void) => () => void
  onSend: (input: UserInput[], mode: 'interject' | 'queue', references?: MessageReference[], titleSource?: string, attachments?: ComposerAttachment[]) => Promise<void> | void
  delayedSend?: DelayedSend
  onCancelDelayedSend?: () => void
  onScheduleSend?: (minutes: 1 | 5 | 10, input: UserInput[], mode: 'interject' | 'queue', references?: MessageReference[], titleSource?: string) => void
  onCommand: (command: ComposerCommand) => Promise<void> | void
  onStop: () => Promise<void> | void
  onDraftChange?: (draft: ComposerDraft, hasContent: boolean) => void
  onCollapse?: () => void
  actions?: (api: ComposerActionApi) => ReactNode
  completionProviders?: ComposerCompletionProvider[]
}

export interface ComposerCompletionProvider {
  key: string
  trigger: string
  loadItems(query: string): Promise<ComposerCompletionItem[]>
}

export interface ComposerActionApi {
  disabled: boolean
  insertSkillPrompt(skillName: string, prompt: string): Promise<boolean>
}

export interface ComposerAttachment {
  /** Claude Skill origin, retained in drafts and rechecked at dispatch after Router. */
  claudeCwd?: string
  path: string
  name: string
  kind: 'image' | 'file' | 'skill'
}

export interface ComposerDraft {
  text: string
  collapsedPastes: CollapsedPaste[]
  attachments: ComposerAttachment[]
}

interface ComposerSuggestion {
  claudeCwd?: string
  kind: 'image' | 'file' | 'skill' | 'command' | 'plugin'
  name: string
  path?: string
  detail: string
  replacement?: string
  complete?: boolean
  id?: string
  group?: string
  insertText?: string
  collapseAsPaste?: boolean
}

function RelayChildProvider({ parent, onError }: { parent: string; onError: (message: string | null) => void }) {
  const key = `relayChildProvider:${parent}`
  const [value, setValue] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let active = true
    runtime.getAppState(key).then(raw => {
      if (!active) return
      const saved = raw === null ? 'auto' : JSON.parse(raw)
      if (!['auto', 'codex', 'superbot'].includes(saved)) throw new Error('未知类型')
      setValue(saved)
    }).catch(error => {
      if (active) onError(`读取子会话类型失败，${error}`)
    })
    return () => { active = false }
  }, [key, onError])

  async function save(next: string) {
    setSaving(true)
    onError(null)
    try {
      await runtime.setAppState(key, JSON.stringify(next))
      setValue(next)
    } catch (error) {
      onError(`保存子会话类型失败，${error}`)
    } finally {
      setSaving(false)
    }
  }

  return <label className="relay-child-provider" title="只影响之后新建的子会话，Auto 由路由会话选择">
    子会话
    <select className="approval-select" aria-label="新建子会话类型" value={value ?? ''} disabled={saving || value === null}
      onChange={event => void save(event.target.value)}>
      {value === null && <option value="">…</option>}
      <option value="auto">Auto</option>
      <option value="superbot">SuperBot</option>
      <option value="codex">Codex</option>
    </select>
  </label>
}

export function Composer({ studyLabel, threadId, relay, onMessageAccepted, variant, standaloneAssistant, provider = 'codex', initialDraft, consumedDraft, projectCard = null, onProjectCardDismissed, disabled: externallyDisabled, delayedSend, onCancelDelayedSend, onScheduleSend, working, foreignActive, onTakeOver, takingOver = false, busy: externallyBusy, contextUsage, workspaceRoot, sendShortcut, focusRequest, autoFocus = true, models, settings, claudeModels = [], claudeSettings, superbotAttachments = false, superbotQueue = false, superbotSteer = false, superbotModels = [], superbotSettings, onSuperbotSettingsChange, rawMode, followUpMode, settingsDisabled, onSettingsChange, onClaudeSettingsChange, onFollowUpModeChange, onSend, onCommand, onStop, onDraftChange, onCollapse, actions, completionProviders = [] }: ComposerProps) {
  const assistant = variant === 'assistant'
  const canAttach = provider !== 'superbot' || superbotAttachments
  const supportsFollowUp = provider !== 'superbot' || superbotQueue
  const disabled = externallyDisabled || Boolean(delayedSend)
  const [delayMenuOpen, setDelayMenuOpen] = useState(false)
  const sendButtonRef = useRef<HTMLButtonElement>(null)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const busy = externallyBusy || submitting
  const [text, setText] = useState(initialDraft?.text ?? '')
  const [collapsedPastes, setCollapsedPastes] = useState<CollapsedPaste[]>(initialDraft?.collapsedPastes ?? [])
  const [attachments, setAttachments] = useState<ComposerAttachment[]>(initialDraft?.attachments ?? [])
  const [modeOpen, setModeOpen] = useState(false)
  const [attachmentBusy, setAttachmentBusy] = useState(false)
  const [cursor, setCursor] = useState<number | null>(0)
  const [fileMatches, setFileMatches] = useState<FuzzyFileSearchResult[]>([])
  const [pluginItems, setPluginItems] = useState<ComposerCompletionItem[]>([])
  const [skills, setSkills] = useState<CodexSkill[]>([])
  const [loadedSkillsRoot, setLoadedSkillsRoot] = useState<string | null>(null)
  const [suggestionBusy, setSuggestionBusy] = useState(false)
  const [suggestionError, setSuggestionError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [highlightedSuggestion, setHighlightedSuggestion] = useState(0)
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false)
  const [composing, setComposing] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  const highlightRef = useRef<HTMLDivElement>(null)
  const [correctionFeedback, setCorrectionFeedback] = useState('')
  const [correctionFeedbackStatus, setCorrectionFeedbackStatus] = useState('')
  const [savingCorrection, setSavingCorrection] = useState(false)
  const [correctionFeedbackVisible, setCorrectionFeedbackVisible] = useState(false)
  const [correctionHover, setCorrectionHover] = useState<{ original: string; left: number; top: number } | null>(null)
  useEffect(() => { setCorrectionHover(null) }, [text, composing, disabled, busy])
  const correction = useInputCorrection(text, composing, !!disabled || !!busy, collapsedPastes, ref, (next, edits, nextCursor) => {
    let pastes = collapsedPastes
    let offset = 0
    const changes = edits.map((edit) => {
      const start = edit.start - offset
      const before = edit.before
      const after = edit.after
      offset += edit.after.length - edit.before.length
      return { start, before, after }
    })
    for (const change of changes.sort((a, b) => b.start - a.start)) {
      pastes = reconcilePasteEdit(pastes, change.start, change.start + change.before.length, change.after.length - change.before.length)
    }
    setCollapsedPastes(pastes)
    setText(next)
    setCursor(nextCursor)
  }, !standaloneAssistant, threadId ?? '')
  useEffect(() => { if (correction.revision > 0) setCorrectionFeedbackVisible(true) }, [correction.revision])
  useEffect(() => onMessageAccepted?.((acceptedId) => {
    if (acceptedId !== threadId) return
    setCorrectionFeedbackVisible(false)
    setCorrectionFeedback('')
    setCorrectionFeedbackStatus('')
  }), [onMessageAccepted, threadId])
  const saveCorrectionFeedback = async () => {
    setSavingCorrection(true); setCorrectionFeedbackStatus('')
    try { await addReplacement(correctionFeedback); setCorrectionFeedback(''); setCorrectionFeedbackStatus('替换规则已保存'); correction.noteInput() }
    catch (error) { setCorrectionFeedbackStatus(error instanceof Error ? error.message : String(error)) }
    finally { setSavingCorrection(false) }
  }

  const pendingProjectCursor = useRef<{ text: string; cursor: number } | null>(null)
  const previousFocusRequestRef = useRef(focusRequest)
  const onDraftChangeRef = useRef(onDraftChange)
  const completionProvidersRef = useRef(completionProviders)
  const selectedModel = models.find((model) => model.model === settings.model) ?? null
  const selectedSuperbotModel = superbotModels.find(model => model.id === superbotSettings?.model)
  const selectedClaudeModel = findClaudeModel(claudeModels, claudeSettings?.model, claudeSettings?.modelOption)
  const fastTier = fastServiceTier(selectedModel)
  const fastEnabled = fastTier?.id === settings.serviceTier
  const previousStandardEffort = useRef<{ threadId: typeof threadId; model: string; effort: string } | null>(null)
  const efforts = selectedModel?.supportedReasoningEfforts ?? []
  const persistentEffort = efforts.find(({ reasoningEffort }) => reasoningEffort === 'persistent')
  const hasMaxEffort = efforts.some(({ reasoningEffort }) => reasoningEffort === 'max')
  const orderedEfforts = efforts.flatMap((option) => {
    if (option.reasoningEffort === 'persistent' && hasMaxEffort) return []
    if (option.reasoningEffort === 'max' && persistentEffort) return [option, persistentEffort]
    return [option]
  })
  const standardEfforts = efforts.filter(({ reasoningEffort }) => reasoningEffort !== 'ultra' && reasoningEffort !== 'persistent')
  const showUltra = !assistant && provider === 'codex' && selectedModel?.model === settings.model
    && standardEfforts.length > 0 && efforts.some(({ reasoningEffort }) => reasoningEffort === 'ultra')
  const ultraActive = settings.effort === 'ultra'
  const effortTone = reasoningEffortTone(settings.effort)
  const selectedStandardEffort = standardEfforts.find(({ reasoningEffort }) => reasoningEffort === settings.effort)?.reasoningEffort
  useEffect(() => {
    if (showUltra && selectedStandardEffort) {
      previousStandardEffort.current = { threadId, model: settings.model, effort: selectedStandardEffort }
    }
  }, [selectedStandardEffort, settings.model, showUltra, threadId])
  const previousEffort = previousStandardEffort.current
  const rememberedEffort = previousEffort?.threadId === threadId && previousEffort?.model === settings.model ? previousEffort.effort : null
  const standardEffort = standardEfforts.find(({ reasoningEffort }) => reasoningEffort === rememberedEffort)?.reasoningEffort
    ?? standardEfforts.find(({ reasoningEffort }) => reasoningEffort === selectedModel?.defaultReasoningEffort)?.reasoningEffort
    ?? standardEfforts[0]?.reasoningEffort ?? 'medium'
  const [studySettingsOpen, setStudySettingsOpen] = useState(false)
  const showSettings = !studyLabel || studySettingsOpen
  const yoloEnabled = provider === 'claude'
    ? claudeSettings?.permissionMode === 'bypassPermissions'
    : isYoloMode(settings)
  const imageUnsupported = provider === 'codex' && attachments.some((item) => item.kind === 'image') && selectedModel !== null && !selectedModel.inputModalities.includes('image')
  const expandedText = useMemo(() => expandCollapsedPastes(text, collapsedPastes), [collapsedPastes, text])
  const hasContent = Boolean(expandedText.trim() || attachments.length)
  const visibleAttachments = attachments.filter((attachment) => !collapsedPastes.some((paste) => paste.reference?.kind === 'skill' && paste.reference.path === attachment.path))
  const providerChars = useMemo(() => completionProviders.map((item) => item.trigger).join(''), [completionProviders])
  const trigger = useMemo(() => provider === 'superbot' ? null : activeComposerTrigger(text, cursor, providerChars), [cursor, providerChars, text, provider])
  const triggerKind = trigger?.kind ?? null
  const triggerChar = trigger?.triggerChar ?? null
  const triggerQuery = trigger?.query ?? ''

  const suggestions = useMemo<ComposerSuggestion[]>(() => {
    if (provider === 'superbot' || !trigger || suggestionsDismissed) return []
    if (trigger.kind === 'file') {
      return fileMatches
        .filter((match) => match.match_type === 'file')
        .slice(0, 8)
        .map((match) => ({
          kind: isSupportedImagePath(match.path) ? 'image' : 'file',
          name: match.file_name || match.path.split(/[\\/]/).pop() || match.path,
          path: absoluteMentionPath(match.root, match.path),
          detail: match.path,
        }))
    }
    if (trigger.kind === 'command') return attachments.length > 0 ? [] : commandSuggestions(trigger.query, models, selectedModel, claudeModels, selectedClaudeModel, provider)
    if (trigger.kind === 'plugin') {
      return pluginItems.map((item) => ({
        kind: 'plugin',
        id: item.id,
        name: item.title,
        detail: item.subtitle ?? '',
        group: item.group,
        insertText: item.insertText,
        collapseAsPaste: item.collapseAsPaste,
      }))
    }
    const query = trigger.query.toLocaleLowerCase()
    return skills
      .filter((skill) => skill.enabled && (!query || skill.name.toLocaleLowerCase().includes(query) || skill.description.toLocaleLowerCase().includes(query)))
      .slice(0, 8)
      .map((skill) => ({ kind: 'skill', name: skill.name, path: skill.path, detail: skill.description,
        ...(provider === 'claude' ? { claudeCwd: workspaceRoot! } : {}) }))
  }, [attachments.length, claudeModels, fileMatches, models, pluginItems, provider, selectedClaudeModel, selectedModel, skills, suggestionsDismissed, trigger, workspaceRoot])
  const suggestionsOpen = Boolean(trigger && !(assistant && trigger.kind === 'command') && !suggestionsDismissed && !(trigger.kind === 'command' && attachments.length > 0))

  useLayoutEffect(() => { onDraftChangeRef.current = onDraftChange }, [onDraftChange])
  useLayoutEffect(() => { completionProvidersRef.current = completionProviders }, [completionProviders])

  // —— 项目背景卡（第 0 轮注入）同步 ——
  // spec（App 驱动的绑定意图）是单一事实源；折叠卡是它在输入框里的投影。
  // 本 effect 负责把 spec 同步成第一张项目卡：插入 / 替换 / 移除。
  // 只有用户编辑事件可以触发解绑；同步和发送清空都不触发。
  useLayoutEffect(() => {
    const existing = findProjectCard(collapsedPastes)
    const wantId = projectCard?.projectId ?? null
    const haveId = existing?.origin?.kind === 'project-doc' ? existing.origin.projectId : null
    const label = projectCard ? projectCardLabel(projectCard) : null
    // 已同步：卡的 projectId 与 label 都与 spec 一致，不动。
    if (haveId === wantId && (wantId === null || existing?.label === label)) return

    // 先移除现有项目卡（如有），再按需插入新卡。移除 = 删掉 label 文本区间。
    let nextText = text
    let nextPastes = collapsedPastes
    if (existing) {
      nextText = `${text.slice(0, existing.start)}${text.slice(existing.end)}`
      nextPastes = reconcileCollapsedPastes(text, nextText, collapsedPastes)
    }
    if (projectCard && label) {
      // 项目卡固定在输入框最开头（第一行）。
      if (!nextText.startsWith('\n')) {
        const separated = `\n${nextText}`
        nextPastes = reconcileCollapsedPastes(nextText, separated, nextPastes)
        nextText = separated
      }
      const inserted = insertCollapsedPaste(nextText, 0, 0, projectCard.content, nextPastes, label, {
        kind: 'project-doc',
        projectId: projectCard.projectId,
      })
      nextText = inserted.text
      nextPastes = inserted.pastes
      if (!existing) pendingProjectCursor.current = { text: nextText, cursor: inserted.cursor + 1 }
    }
    setText(nextText)
    setCollapsedPastes(nextPastes)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectCard?.projectId, projectCard?.seq, projectCard?.name, projectCard?.content])

  useLayoutEffect(() => {
    const pending = pendingProjectCursor.current
    if (!pending || pending.text !== text) return
    ref.current?.setSelectionRange(pending.cursor, pending.cursor)
    setCursor(pending.cursor)
    pendingProjectCursor.current = null
    // Browser focus/selection restoration can run after layout effects.
    const frame = requestAnimationFrame(() => {
      if (ref.current?.value === pending.text) ref.current.setSelectionRange(pending.cursor, pending.cursor)
    })
    return () => cancelAnimationFrame(frame)
  }, [text])

  const updatePastesFromUserEdit = (nextPastes: CollapsedPaste[]) => {
    if (projectCard && findProjectCard(collapsedPastes) && !findProjectCard(nextPastes)) {
      onProjectCardDismissed?.()
    }
    const removedSkills = collapsedPastes.filter((paste) => paste.reference?.kind === 'skill'
      && !nextPastes.some((next) => next.reference?.kind === 'skill' && next.reference.path === paste.reference?.path))
    if (removedSkills.length) setAttachments((current) => current.filter((item) => !removedSkills.some((paste) => paste.reference?.path === item.path)))
    setCollapsedPastes(nextPastes)
  }

  useLayoutEffect(() => {
    onDraftChangeRef.current?.({ text, collapsedPastes, attachments }, hasContent)
  }, [attachments, collapsedPastes, hasContent, text])

  const currentDraftRef = useRef<ComposerDraft>({ text, collapsedPastes, attachments })
  useLayoutEffect(() => { currentDraftRef.current = { text, collapsedPastes, attachments } }, [text, collapsedPastes, attachments])
  // Project programmatic draft updates into a mounted Composer only when its
  // live value still matches the previous parent snapshot (preserve user edits).
  const previousInitialDraft = useRef(initialDraft)
  useLayoutEffect(() => {
    const previous = previousInitialDraft.current
    previousInitialDraft.current = initialDraft
    if (!initialDraft || initialDraft === previous) return
    // Parent echoes of the same editable draft must preserve the local project card projection.
    if (sameComposerDraft(currentDraftRef.current, initialDraft)) return
    const empty = { text: '', attachments: [], collapsedPastes: [] }
    if (!sameComposerDraft(currentDraftRef.current, previous ?? empty)) return
    correction.cancel()
    setText(initialDraft.text)
    setAttachments(initialDraft.attachments)
    setCollapsedPastes(initialDraft.collapsedPastes)
  }, [initialDraft])
  const previousConsumedDraft = useRef(consumedDraft)
  useLayoutEffect(() => {
    if (previousConsumedDraft.current === consumedDraft) return
    previousConsumedDraft.current = consumedDraft
    if (!sameComposerDraft(currentDraftRef.current, consumedDraft)) return
    correction.cancel()
    setText('')
    setCollapsedPastes([])
    setAttachments([])
    setCursor(0)
  }, [consumedDraft])

  useEffect(() => { if (autoFocus) ref.current?.focus() }, [autoFocus, disabled])
  useEffect(() => {
    const explicitlyRequested = focusRequest !== previousFocusRequestRef.current
    previousFocusRequestRef.current = focusRequest
    if (autoFocus || explicitlyRequested) ref.current?.focus()
  }, [autoFocus, focusRequest])

  useEffect(() => {
    if (!working) setModeOpen(false)
  }, [working])

  useEffect(() => {
    const textarea = ref.current
    if (!textarea || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (highlightRef.current) highlightRef.current.style.width = `${textarea.clientWidth}px`
    })
    observer.observe(textarea)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    setSuggestionBusy(false)
    setSuggestionError(null)
  }, [provider, workspaceRoot, triggerKind])

  useEffect(() => {
    setSkills([])
    setLoadedSkillsRoot(null)
  }, [workspaceRoot, provider])

  const loadSkills = async (): Promise<CodexSkill[]> => {
    if (provider === 'claude') {
      const result = await runtime.listClaudeSkills(workspaceRoot!)
      return result.data.map(skill => ({ ...skill, enabled: true, scope: 'claude', pluginId: null,
        path: `claude-skill:${encodeURIComponent(workspaceRoot!)}/${encodeURIComponent(skill.name)}` }))
    }
    const result = await appServer.listSkills(workspaceRoot!)
    return result.data.flatMap(entry => entry.skills)
  }

  useEffect(() => {
    if (provider === 'superbot' || triggerKind !== 'skill' || !workspaceRoot || loadedSkillsRoot === workspaceRoot) return
    let disposed = false
    setSuggestionBusy(true)
    setSuggestionError(null)
    void loadSkills()
      .then((result) => {
        if (disposed) return
        setSkills(result)
        setLoadedSkillsRoot(workspaceRoot)
      })
      .catch((error) => { if (!disposed) setSuggestionError(error instanceof Error ? error.message : String(error)) })
      .finally(() => { if (!disposed) setSuggestionBusy(false) })
    return () => { disposed = true }
  }, [loadedSkillsRoot, provider, triggerKind, workspaceRoot])

  useEffect(() => {
    if (provider === 'superbot' || triggerKind !== 'file' || !workspaceRoot) {
      setFileMatches([])
      return undefined
    }
    let disposed = false
    setFileMatches([])
    const timeout = window.setTimeout(() => {
      setSuggestionBusy(true)
      setSuggestionError(null)
      const search = provider === 'claude'
        ? runtime.searchClaudeFiles(workspaceRoot, triggerQuery)
        : appServer.fuzzyFileSearch(triggerQuery, [workspaceRoot], crypto.randomUUID())
      void search.then((result) => {
        if (!disposed) setFileMatches(result.files)
      }).catch((error) => {
        if (!disposed) setSuggestionError(error instanceof Error ? error.message : String(error))
      }).finally(() => {
        if (!disposed) setSuggestionBusy(false)
      })
    }, 100)
    return () => {
      disposed = true
      window.clearTimeout(timeout)
    }
  }, [provider, triggerKind, triggerQuery, workspaceRoot])

  const providerKeys = completionProviders.map((entry) => `${entry.key}:${entry.trigger}`).join('|')
  useEffect(() => {
    if (triggerKind !== 'plugin' || !triggerChar) {
      setPluginItems([])
      return undefined
    }
    const providers = completionProvidersRef.current.filter((entry) => entry.trigger === triggerChar)
    if (providers.length === 0) {
      setPluginItems([])
      return undefined
    }
    let disposed = false
    setPluginItems([])
    const timeout = window.setTimeout(() => {
      setSuggestionBusy(true)
      setSuggestionError(null)
      void Promise.all(providers.map((entry) => entry.loadItems(triggerQuery))).then((results) => {
        if (!disposed) setPluginItems(results.flat())
      }).catch((error) => {
        if (!disposed) setSuggestionError(error instanceof Error ? error.message : String(error))
      }).finally(() => {
        if (!disposed) setSuggestionBusy(false)
      })
    }, 80)
    return () => {
      disposed = true
      window.clearTimeout(timeout)
    }
  }, [providerKeys, triggerChar, triggerKind, triggerQuery])

  useEffect(() => { setHighlightedSuggestion(0) }, [triggerKind, triggerQuery])

  const submission = useMemo(() => provider === 'superbot'
    ? { input: [{ type: 'text' as const, text: expandedText, text_elements: [] }], references: [] }
    : provider === 'codex'
    ? composerSubmission(text, collapsedPastes, attachments)
    : { input: composerInputs(expandedText, attachments, collapsedPastes.length > 0, false), references: [] },
  [provider, text, attachments, collapsedPastes, expandedText])

  const submitDraft = async () => {
    if (!hasContent || disabled || busy || imageUnsupported || (!supportsFollowUp && working)) return
    if (attachments.some(item => item.kind === 'skill' && (provider === 'claude'
      ? item.claudeCwd !== workspaceRoot : item.claudeCwd !== undefined))) {
      setActionError('Skill 的 Provider 或工作区已变化，请移除后重新选择。')
      return
    }
    const sentDraft = currentDraftRef.current
    const command = assistant || provider === 'superbot' ? null : parseComposerCommand(expandedText, attachments.length > 0)
    if (command) {
      if (settingsLocked && ['model', 'reasoning', 'permissions'].includes(command.name)) {
        setActionError('请等待当前回合结束后再修改会话设置。')
        return
      }
      if (command.name === 'model' && (provider === 'claude'
        ? !claudeModels.some((model) => model.value === command.model)
        : !models.some((model) => model.model === command.model))) {
        setActionError(`${provider === 'claude' ? 'Claude' : 'App Server'} 不支持模型 ${command.model}。`)
        return
      }
      if (command.name === 'reasoning' && provider === 'codex' && !selectedModel?.supportedReasoningEfforts.some((effort) => effort.reasoningEffort === command.effort)) {
        setActionError(`当前模型不支持推理强度 ${command.effort}。`)
        return
      }
      try {
        await onCommand(command)
      } catch {
        return
      }
    }
    else {
      try {
        if (provider === 'superbot') await onSend(submission.input, followUpMode, submission.references, titleSourceText(text, collapsedPastes), attachments)
        else await onSend(submission.input, followUpMode, submission.references, titleSourceText(text, collapsedPastes))
      } catch {
        return
      }
    }
    if (!sameComposerDraft(currentDraftRef.current, sentDraft)) return
    correction.cancel()
    setText('')
    setCollapsedPastes([])
    setAttachments([])
    setFileMatches([])
    setPluginItems([])
    setCursor(0)
    setSuggestionsDismissed(false)
  }

  // onSend 包括发送后的绑定落盘；在整个流程结束前不接受重复提交。
  const submit = async () => {
    if (submittingRef.current) return
    correction.cancel()
    submittingRef.current = true
    setSubmitting(true)
    try {
      await submitDraft()
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const canSchedule = Boolean(onScheduleSend) && hasContent && !disabled && !busy && !attachmentBusy && !imageUnsupported
    && (assistant || provider === 'superbot' || !parseComposerCommand(expandedText, attachments.length > 0))
  useEffect(() => { if (!canSchedule) setDelayMenuOpen(false) }, [canSchedule])

  const stopping = working && (!hasContent || !supportsFollowUp)
  const runPrimaryAction = () => stopping ? onStop() : submit()

  const chooseSuggestion = async (suggestion: ComposerSuggestion) => {
    if (!trigger) return
    if (suggestion.kind === 'plugin') {
      const body = suggestion.insertText ?? ''
      if (suggestion.collapseAsPaste) correction.cancel()
      else correction.notePaste(trigger.start, trigger.end, body)
      const next = suggestion.collapseAsPaste
        ? (() => {
          const stripped = replaceComposerTrigger(text, trigger, '')
          const rebased = reconcileCollapsedPastes(text, stripped.text, collapsedPastes)
          const label = `[Prompt: ${suggestion.name.replace(/\s+/g, ' ').trim().slice(0, 30)}]`
          return insertCollapsedPaste(stripped.text, stripped.cursor, stripped.cursor, body, rebased, label)
        })()
        : (() => {
          const replaced = replaceComposerTrigger(text, trigger, body)
          return { text: replaced.text, cursor: replaced.cursor, pastes: reconcileCollapsedPastes(text, replaced.text, collapsedPastes) }
        })()
      setText(next.text)
      updatePastesFromUserEdit(next.pastes)
      setCursor(next.cursor)
      setPluginItems([])
      requestAnimationFrame(() => {
        ref.current?.focus()
        ref.current?.setSelectionRange(next.cursor, next.cursor)
      })
      return
    }
    if (suggestion.kind === 'image') {
      setAttachmentBusy(true)
      setActionError(null)
      try {
        await runtime.validateComposerImage(suggestion.path!)
      } catch (error) {
        setActionError(error instanceof Error ? error.message : String(error))
        return
      } finally {
        setAttachmentBusy(false)
      }
    }
    const replacement = provider === 'claude' && suggestion.kind === 'file'
      ? suggestion.path! : suggestionReplacement(suggestion)
    const label = suggestion.kind === 'file' ? `[${suggestion.name}]` : replacement
    const next = replaceComposerTrigger(text, trigger, label)
    const nextPastes = reconcilePasteEdit(collapsedPastes, trigger.start, trigger.end, next.text.length - text.length)
    if (suggestion.kind === 'file' || suggestion.kind === 'skill' || suggestion.kind === 'command') {
      nextPastes.push({
        start: trigger.start, end: trigger.start + label.length, label, content: replacement,
        reference: { kind: suggestion.kind, path: suggestion.path, name: suggestion.name },
      })
      nextPastes.sort((a, b) => a.start - b.start)
    }
    updatePastesFromUserEdit(nextPastes)
    setText(next.text)
    setCursor(next.cursor)
    setAttachments((current) => !shouldAttachSuggestion(suggestion.kind) || current.some((item) => item.kind === suggestion.kind && item.path === suggestion.path)
      ? current
      : [...current, { kind: suggestion.kind, name: suggestion.name, path: suggestion.path!,
        ...(suggestion.claudeCwd !== undefined ? { claudeCwd: suggestion.claudeCwd } : {}) }])
    setFileMatches([])
    setSuggestionsDismissed(suggestion.kind === 'command' && Boolean(suggestion.complete))
    requestAnimationFrame(() => {
      // Typing can advance before this frame; retain the newer caret and trigger.
      if (currentDraftRef.current.text !== next.text) return
      ref.current?.focus()
      ref.current?.setSelectionRange(next.cursor, next.cursor)
    })
  }

  const addFiles = async () => {
    if (!canAttach) return
    setAttachmentBusy(true)
    try {
      const paths = await runtime.chooseComposerFiles()
      const candidates = await Promise.all(paths.map(async (path) => {
        const attachment = attachmentFromPath(path)
        if (attachment.kind === 'image') await runtime.validateComposerImage(path)
        return attachment
      }))
      setAttachments((current) => {
        const known = new Set(current.map((item) => item.path))
        return [...current, ...candidates.filter((attachment) => !known.has(attachment.path))]
      })
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    } finally {
      setAttachmentBusy(false)
    }
  }

  const insertSkillPrompt = async (skillName: string, prompt: string): Promise<boolean> => {
    if (!workspaceRoot) {
      setActionError('当前会话没有 workspace，无法加载 Skill。')
      return false
    }
    setActionError(null)
    try {
      const result = await loadSkills()
      const skill = result
        .find((candidate) => candidate.enabled && candidate.name === skillName)
      if (!skill) {
        setActionError(`Skill ${skillName} 未启用或不可用。`)
        return false
      }
      correction.notePaste(0, 0, prompt.trim())
      const nextText = insertComposerPrompt(text, prompt)
      const offset = text.trim() ? prompt.trim().length + 2 : 0
      setCollapsedPastes((current) => current.map((paste) => ({
        ...paste,
        start: paste.start + offset,
        end: paste.end + offset,
      })))
      setText(nextText)
      setCursor(nextText.length)
      setAttachments((current) => current.some((item) => item.kind === 'skill' && item.name === skill.name)
        ? current
        : [...current, { kind: 'skill', name: skill.name, path: skill.path,
          ...(provider === 'claude' ? { claudeCwd: workspaceRoot } : {}) }])
      requestAnimationFrame(() => {
        ref.current?.focus()
        ref.current?.setSelectionRange(nextText.length, nextText.length)
      })
      return true
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
      return false
    }
  }

  // App Server does not accept model/effort overrides on turn/steer. Keep the
  // controls stable until the active turn ends so their meaning stays truthful.
  const settingsLocked = disabled || busy || settingsDisabled || working
  const updateSettings = (patch: Partial<ThreadCodexSettings>) => {
    void Promise.resolve(onSettingsChange(patch)).catch(() => undefined)
  }
  const updateClaudeSettings = (patch: Partial<ClaudeSessionSettings>) => {
    void Promise.resolve(onClaudeSettingsChange?.(patch)).catch(() => undefined)
  }

  return (
    <div className="composer-zone">
      {delayedSend && <DelayedSendStatus job={delayedSend} onCancel={() => onCancelDelayedSend?.()} />}
      {foreignActive && <div className="foreign-active-note">
        此会话由其他客户端运行，当前只读。
        {onTakeOver && <button type="button" disabled={takingOver} onClick={onTakeOver}>
          {takingOver ? '接管中…' : '接管会话'}
        </button>}
      </div>}
      {(correctionFeedbackVisible || correction.edits.length > 0) && <div className="composer-correction" aria-label="输入纠正">
        {correction.edits.length > 0 && <CorrectionReview text={text} edits={correction.edits} disabled={!!disabled || !!busy || composing} undo={correction.undo} />}
        {correctionFeedbackVisible && <>
          <label>反馈 <input aria-label="纠正反馈" placeholder="原词 → 替换词" value={correctionFeedback} disabled={disabled || savingCorrection} onChange={(event) => { setCorrectionFeedback(event.target.value); setCorrectionFeedbackStatus('') }} onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); void saveCorrectionFeedback() }
          }} /></label>
          <button type="button" disabled={disabled || savingCorrection || !correctionFeedback.trim()} onClick={() => void saveCorrectionFeedback()}>保存</button>
          {(correctionFeedbackStatus || correction.error) && <span role="status">{correctionFeedbackStatus || correction.error}</span>}
        </>}
      </div>}
      <div className={`composer-card ${disabled ? 'disabled' : ''}`} data-composer-card>
        {visibleAttachments.length > 0 && (
          <div className="composer-attachments">
            {visibleAttachments.map((attachment) => (
              <span key={attachment.path} title={attachment.path}>
                {attachment.kind === 'image' ? <Image size={13} /> : attachment.kind === 'skill' ? <Sparkles size={13} /> : <FileText size={13} />}
                <span>{attachment.name}</span>
                <button type="button" disabled={disabled || busy} onClick={() => setAttachments((current) => current.filter((item) => item.path !== attachment.path))} aria-label={`移除 ${attachment.name}`}><X size={12} /></button>
              </span>
            ))}
          </div>
        )}
        <div className={`composer-text-editor${collapsedPastes.length ? ' has-project-card' : ''}${correction.edits.length ? ' has-corrections' : ''}`}
          onMouseLeave={() => setCorrectionHover(null)}
          onMouseDown={() => setCorrectionHover(null)}
          onMouseMove={(event) => {
            if (composing || disabled || busy || event.buttons) { setCorrectionHover(null); return }
            const bounds = event.currentTarget.getBoundingClientRect()
            for (const span of highlightRef.current?.querySelectorAll<HTMLElement>('[data-correction-original]') ?? []) {
              const margin = span.textContent ? 0 : 4
              for (const rect of span.getClientRects()) {
                if (event.clientX >= rect.left - margin && event.clientX < rect.right + margin && event.clientY >= rect.top && event.clientY < rect.bottom) {
                  setCorrectionHover({ original: span.dataset.correctionOriginal!, left: Math.min(Math.max(0, rect.left - bounds.left), Math.max(0, bounds.width - 320)), top: rect.top - bounds.top })
                  return
                }
              }
            }
            setCorrectionHover(null)
          }}>
          <div className="composer-text-highlight" ref={highlightRef} aria-hidden="true">
            <ProjectCardHighlight text={text} pastes={collapsedPastes} corrections={correction.edits} />
          </div>
          {correctionHover && <div className="composer-correction-tooltip" role="tooltip" aria-label="纠正前的原文" style={{ left: correctionHover.left, top: correctionHover.top }}>原文：{correctionHover.original}</div>}
        <ComposerTextarea
          textareaRef={ref}
          diagnosticThreadId={threadId}
          highlightRef={highlightRef}
          composing={composing}
          sendShortcut={sendShortcut}
          onSendShortcut={() => void submit()}
          value={text}
          onScroll={(event) => { setCorrectionHover(null); if (highlightRef.current) highlightRef.current.scrollTop = event.currentTarget.scrollTop }}
          onBlur={() => setCorrectionHover(null)}
          disabled={disabled || busy || attachmentBusy}
          aria-label={assistant ? '给助理发消息' : undefined}
          placeholder={assistant ? '给 Harness 助理发送消息' : foreignActive ? '等待其他客户端完成当前轮' : studyLabel ? `给${studyLabel}发消息，写下你的答案或问题` : provider === 'superbot' ? '给 Superbot 发送消息' : provider === 'claude' ? '给 Claude 发送消息' : '给 Codex 发送消息'}
          onChange={(event) => {
            correction.noteInput()
            const nextText = event.target.value
            setActionError(null)
            const nextPastes = reconcileCollapsedPastes(text, nextText, collapsedPastes)
            updatePastesFromUserEdit(nextPastes)
            setText(nextText)
            setCursor(event.target.selectionStart)
            setSuggestionsDismissed(false)
            setAttachments((current) => current.filter((item) => item.kind !== 'skill' || nextPastes.some((paste) => paste.reference?.path === item.path) || hasSkillMarker(nextText, item.name)))
          }}
          onCompositionStart={() => { correction.compositionStart(); setComposing(true) }}
          onCompositionEnd={() => { correction.compositionEnd(); setComposing(false); correction.noteInput() }}
          onPaste={(event) => {
            if (clipboardHasImage(event.clipboardData)) {
              event.preventDefault()
              if (!canAttach) { setActionError('此会话不支持上传附件'); return }
              setAttachmentBusy(true)
              setActionError(null)
              void runtime.pasteComposerImage()
                .then((image) => setAttachments((current) => [...current, { path: image.path, name: image.name, kind: 'image' }]))
                .catch((error) => setActionError(error instanceof Error ? error.message : String(error)))
                .finally(() => setAttachmentBusy(false))
              return
            }
            const content = event.clipboardData.getData('text/plain')
            if (!shouldCollapsePaste(content)) { correction.notePaste(event.currentTarget.selectionStart, event.currentTarget.selectionEnd, content); return }
            event.preventDefault()
            const textarea = event.currentTarget
            const next = insertCollapsedPaste(text, textarea.selectionStart, textarea.selectionEnd, content, collapsedPastes)
            setText(next.text)
            updatePastesFromUserEdit(next.pastes)
            setCursor(next.cursor)
            setSuggestionsDismissed(false)
            setAttachments((current) => current.filter((item) => item.kind !== 'skill' || next.pastes.some((paste) => paste.reference?.path === item.path) || hasSkillMarker(next.text, item.name)))
            requestAnimationFrame(() => {
              ref.current?.focus()
              ref.current?.setSelectionRange(next.cursor, next.cursor)
            })
          }}
          onClick={(event) => setCursor(event.currentTarget.selectionStart)}
          onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
          onKeyDown={(event) => {
            if ((event.key === 'Backspace' || event.key === 'Delete') && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              const { selectionStart: start, selectionEnd: end } = event.currentTarget
              const touched = collapsedPastes.filter((paste) => paste.reference).filter((paste) => start === end
                ? event.key === 'Backspace' ? start > paste.start && start <= paste.end : start >= paste.start && start < paste.end
                : start < paste.end && end > paste.start)
              if (touched.length) {
                event.preventDefault()
                const from = Math.min(start, ...touched.map((paste) => paste.start))
                const to = Math.max(end, ...touched.map((paste) => paste.end))
                const nextText = text.slice(0, from) + text.slice(to)
                updatePastesFromUserEdit(reconcilePasteEdit(collapsedPastes, from, to, from - to))
                setText(nextText)
                setCursor(from)
                requestAnimationFrame(() => ref.current?.setSelectionRange(from, from))
                return
              }
            }
            if (suggestionsOpen && suggestions.length > 0 && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const direction = event.key === 'ArrowDown' ? 1 : -1
                setHighlightedSuggestion((current) => (current + direction + suggestions.length) % suggestions.length)
                return
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                const suggestion = suggestions[highlightedSuggestion] ?? suggestions[0]
                if (event.key === 'Enter' && suggestion.kind === 'command' && suggestion.complete && text.trim() === suggestion.replacement) {
                  // Let the normal send path execute an already complete local command.
                } else {
                  event.preventDefault()
                  void chooseSuggestion(suggestion)
                  return
                }
              }
            }
            if (suggestionsOpen && event.key === 'Escape') {
              event.preventDefault()
              setSuggestionsDismissed(true)
              return
            }
          }}
        />
        </div>
        {suggestionsOpen && (
          <div className="composer-suggestions" role="listbox" aria-label={triggerKind === 'file' ? '文件建议' : triggerKind === 'skill' ? '技能建议' : triggerKind === 'plugin' ? '补全建议' : '命令建议'}>
            <div className="composer-suggestions-label">{triggerKind === 'file' ? '@ 文件' : triggerKind === 'skill' ? '$ Skill' : triggerKind === 'plugin' ? `${triggerChar} 建议` : '/ 命令'}</div>
            {suggestions.map((suggestion, index) => {
              const showGroup = suggestion.kind === 'plugin' && Boolean(suggestion.group) && (index === 0 || suggestions[index - 1]?.group !== suggestion.group)
              return (
                <Fragment key={`${suggestion.kind}:${suggestion.id ?? suggestion.path ?? suggestion.replacement ?? suggestion.name}`}>
                  {showGroup && <div className="composer-suggestions-label group">{suggestion.group}</div>}
                  <button
                    type="button"
                    role="option"
                    aria-selected={index === highlightedSuggestion}
                    className={index === highlightedSuggestion ? 'selected' : ''}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void chooseSuggestion(suggestion)}
                  >
                    {suggestion.kind === 'image' ? <Image size={14} /> : suggestion.kind === 'skill' ? <Sparkles size={14} /> : suggestion.kind === 'command' ? <Terminal size={14} /> : suggestion.kind === 'plugin' ? <NotebookPen size={14} /> : <FileText size={14} />}
                    <span><strong>{suggestion.name}</strong><small>{suggestion.detail}</small></span>
                  </button>
                </Fragment>
              )
            })}
            {suggestionBusy && suggestions.length === 0 && <div className="composer-suggestions-state">正在搜索…</div>}
            {!suggestionBusy && !suggestionError && suggestions.length === 0 && <div className="composer-suggestions-state">没有匹配项</div>}
            {suggestionError && <div className="composer-suggestions-state error">{suggestionError}</div>}
          </div>
        )}
        {imageUnsupported && <div className="composer-inline-error">当前模型不支持图片输入，请更换模型或移除图片。</div>}
        {actionError && <div className="composer-inline-error">{actionError}</div>}
        <div className="composer-footer">
          <div className="composer-left-actions">
            {relay && threadId && <RelayChildProvider key={threadId} parent={threadId} onError={setActionError} />}
            {canAttach && <button type="button" className="composer-icon-button" disabled={disabled || busy || attachmentBusy} onClick={() => void addFiles()} title="添加图片或文件" aria-label="添加图片或文件"><Plus size={17} /></button>}
            {studyLabel && <button type="button" className="composer-icon-button" aria-label="对话设置" title="对话设置" aria-expanded={studySettingsOpen} onClick={() => setStudySettingsOpen(open => !open)}>
              <SlidersHorizontal size={16} />
            </button>}
            {studyLabel && !showSettings && yoloEnabled && <span className="study-permission">完全访问</span>}
            {showSettings && <>
            {!assistant && provider === 'codex' && <select className="approval-select" value={settings.approvalPolicy} disabled={settingsLocked} onChange={(event) => updateSettings({ approvalPolicy: event.target.value as ApprovalPolicy })} aria-label="审批模式" title="审批模式">
              <option value="on-request">On request</option>
              <option value="untrusted">Untrusted</option>
              <option value="never">Never</option>
            </select>}
            {provider === 'claude' && claudeSettings && <select className="approval-select claude-permission-select" value={claudeSettings.permissionMode} disabled={settingsLocked} onChange={(event) => updateClaudeSettings({ permissionMode: event.target.value as ClaudeSessionSettings['permissionMode'] })} aria-label="Claude 权限模式" title="Claude 权限模式">
              <option value="default">Ask</option>
              <option value="acceptEdits">Accept edits</option>
              <option value="plan">Plan</option>
              <option value="dontAsk">Don't ask</option>
              <option value="bypassPermissions">Dangerous</option>
            </select>}
            {!assistant && provider !== 'superbot' && <>
            <button
              type="button"
              className={`composer-icon-button yolo-mode-button${yoloEnabled ? ' active' : ''}`}
              disabled={settingsLocked}
              onClick={() => provider === 'claude'
                ? updateClaudeSettings({ permissionMode: yoloEnabled ? 'default' : 'bypassPermissions' })
                : updateSettings(yoloModeSettings(!yoloEnabled))}
              data-tip={provider === 'claude'
                ? (yoloEnabled ? '关闭 Dangerous：恢复 Claude 审批' : '开启 Dangerous：绕过 Claude 权限审批')
                : (yoloEnabled ? '关闭 YOLO：恢复按需审批和工作区沙箱' : '开启 YOLO：不请求审批并允许完整文件系统访问')}
              aria-label={provider === 'claude' ? '切换 Dangerous 模式' : '切换 YOLO 模式'}
              aria-pressed={yoloEnabled}
            >
              <ShieldOff size={14} />
            </button>
            </>}
            {!assistant && provider === 'codex' && fastTier && (
              <button
                type="button"
                className={`composer-icon-button fast-mode-button${fastEnabled ? ' active' : ''}`}
                disabled={settingsLocked}
                onClick={() => updateSettings({ serviceTier: fastEnabled ? null : fastTier.id })}
                data-tip={fastServiceTierTooltip(fastTier)}
                aria-label="切换 Fast 模式"
                aria-pressed={fastEnabled}
              >
                <Zap size={14} fill={fastEnabled ? 'currentColor' : 'none'} />
              </button>
            )}
            {showUltra && <button type="button" className="composer-icon-button reasoning-mode-button"
              disabled={settingsLocked}
              aria-label="切换 Ultra（主动委派）" aria-pressed={ultraActive}
              data-tip={ultraActive ? '关闭 Ultra，恢复推理档位' : '开启 Ultra，允许 Codex 主动委派给子 Agent'}
              onClick={() => updateSettings({ effort: ultraActive ? standardEffort : 'ultra' })}>
              <GitFork size={16} aria-hidden />
            </button>}
            </>}
          </div>
          {onCollapse && (
            <button type="button" className="composer-collapse-toggle expanded" onClick={onCollapse} aria-label="向下收起对话输入框" title="向下收起对话输入框">
              <ChevronDown size={12} />
            </button>
          )}
          <div className="composer-actions">
            {rawMode && <span className="composer-raw-mode" title="输入 /raw 返回渲染视图">RAW</span>}
            {actions?.({ disabled: disabled || busy, insertSkillPrompt })}
            {showSettings && provider === 'codex' && <div className="model-effort-control">
              <select value={settings.model} disabled={settingsLocked || models.length === 0} onChange={(event) => updateSettings({ model: event.target.value })} aria-label="模型" title={selectedModel?.description ?? '模型'}>
                {!selectedModel && settings.model && <option value={settings.model}>{settings.model}（当前不可用）</option>}
                {models.map((model) => <option key={model.id} value={model.model}>{model.displayName}</option>)}
              </select>
              <span className="composer-effort" data-effort={effortTone}>
                <select className="effort-select" data-effort={effortTone} value={settings.effort} disabled={settingsLocked || !selectedModel} onChange={(event) => updateSettings({ effort: event.target.value })} aria-label="推理强度" title={`推理强度：${settings.effort}`}>
                  {orderedEfforts.map((option) => <option key={option.reasoningEffort} value={option.reasoningEffort}>{option.reasoningEffort}</option>)}
                </select>
              </span>
            </div>}
            {showSettings && provider === 'claude' && claudeSettings && <div className="model-effort-control">
              <select value={selectedClaudeModel?.value ?? claudeSettings.model ?? ''} disabled={settingsLocked || claudeModels.length === 0} onChange={(event) => {
                const model = claudeModels.find((candidate) => candidate.value === event.target.value)
                updateClaudeSettings({ model: event.target.value,
                  effort: model?.supportedEffortLevels.includes(claudeSettings.effort ?? '') ? claudeSettings.effort : null })
              }} aria-label="Claude 模型" title={selectedClaudeModel?.description ?? 'Claude 模型'}>
                {!claudeSettings.model && <option value="" disabled>选择模型</option>}
                {claudeSettings.model && !selectedClaudeModel && <option value={claudeSettings.model}>{claudeSettings.modelDisplayName ?? '已保存的模型'}</option>}
                {claudeModels.map((model) => <option key={model.value} value={model.value}>{model.displayName}</option>)}
              </select>
              {selectedClaudeModel?.supportedEffortLevels.length || claudeSettings.effort ? <select className="effort-select" value={claudeSettings.effort ?? ''} disabled={settingsLocked} onChange={(event) => updateClaudeSettings({ effort: event.target.value || null })} aria-label="Claude 推理强度" title={`推理强度：${claudeSettings.effort ?? '默认'}`}>
                <option value="">默认</option>
                {claudeSettings.effort && !selectedClaudeModel?.supportedEffortLevels.includes(claudeSettings.effort) && <option value={claudeSettings.effort}>{claudeSettings.effort}</option>}
                {selectedClaudeModel?.supportedEffortLevels.map((effort) => <option key={effort} value={effort}>{effort}</option>)}
              </select> : null}
            </div>}
            {provider === 'superbot' && superbotSettings && <div className="model-effort-control">
              <select aria-label="Superbot 模型" title="模型" value={superbotSettings.model ?? ''} disabled={settingsLocked} onChange={event => {
                const model = superbotModels.find(candidate => candidate.id === event.target.value)
                onSuperbotSettingsChange?.(model ? { model: model.id, thinking_level: model.thinking?.default_level ?? '' } : { reset: true })
              }}>
                <option value="">跟随 Collab 默认</option>
                {superbotSettings.model && !selectedSuperbotModel && <option value={superbotSettings.model}>{superbotSettings.model}</option>}
                {superbotModels.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
              </select>
              <select className="effort-select" data-effort={reasoningEffortTone(superbotSettings.thinking_level ?? '')} aria-label="Superbot 推理强度" title="推理强度" value={superbotSettings.thinking_level ?? ''} disabled={settingsLocked || !selectedSuperbotModel?.thinking?.supported_levels.length} onChange={event => onSuperbotSettingsChange?.({ ...superbotSettings, thinking_level: event.target.value })}>
                <option value="">默认</option>
                {superbotSettings.thinking_level && !selectedSuperbotModel?.thinking?.supported_levels.some(level => level.value === superbotSettings.thinking_level) && <option value={superbotSettings.thinking_level}>{superbotSettings.thinking_level}</option>}
                {selectedSuperbotModel?.thinking?.supported_levels.map(level => <option key={level.value} value={level.value}>{level.label}</option>)}
              </select>
            </div>}
            {provider !== 'superbot' && <ContextRing usage={contextUsage} provider={provider} />}
            <div className="send-control">
              <ComposerSendButton
                ref={sendButtonRef}
                className={stopping ? 'stop' : undefined}
                disabled={disabled || busy || attachmentBusy || (!working && !hasContent) || (hasContent && imageUnsupported)}
                onClick={() => { setDelayMenuOpen(false); void runPrimaryAction() }}
                onContextMenu={(event) => {
                  event.preventDefault()
                  if (canSchedule) { setModeOpen(false); setDelayMenuOpen(true) }
                }}
                onKeyDown={(event) => {
                  if (canSchedule && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
                    event.preventDefault(); setModeOpen(false); setDelayMenuOpen(true)
                  }
                }}
                aria-haspopup={canSchedule ? 'menu' : undefined}
                aria-expanded={canSchedule ? delayMenuOpen : undefined}
                title={stopping ? '停止当前回合' : working ? (followUpMode === 'queue' ? '排队' : '插话') : '发送消息（右键可延迟发送）'}
                aria-label={stopping ? '停止当前回合' : working ? (followUpMode === 'queue' ? '排队消息' : '插话') : '发送消息'}
              >
                {delayedSend ? <Clock3 size={17} /> : stopping ? <Square size={13} fill="currentColor" /> : null}
              </ComposerSendButton>
              {delayMenuOpen && canSchedule && <DelayedSendMenu
                onClose={() => { setDelayMenuOpen(false); sendButtonRef.current?.focus() }}
                onSelect={(minutes) => {
                  setDelayMenuOpen(false)
                  correction.cancel()
                  onScheduleSend?.(minutes, submission.input, followUpMode, submission.references, titleSourceText(text, collapsedPastes))
                }}
              />}
              {supportsFollowUp && working && !foreignActive && (
                <button type="button" className="follow-up-toggle" disabled={busy} onClick={() => { setDelayMenuOpen(false); setModeOpen((open) => !open) }} title={`默认：${followUpMode === 'queue' ? '排队' : '插话'}`} aria-label="选择后续消息默认行为"><ChevronDown size={13} /></button>
              )}
              {working && !foreignActive && modeOpen && (
                <div className="follow-up-menu">
                  <button type="button" className={followUpMode === 'queue' ? 'selected' : ''} onClick={() => { onFollowUpModeChange('queue'); setModeOpen(false) }}><strong>默认排队</strong><small>当前回合完成后，开始新的回合</small></button>
                  <button type="button" disabled={provider === 'superbot' && !superbotSteer} title={provider === 'superbot' && !superbotSteer ? '云端当前暂不支持插话' : undefined} className={followUpMode === 'interject' ? 'selected' : ''} onClick={() => { onFollowUpModeChange('interject'); setModeOpen(false) }}><strong>默认插话</strong><small>不停止当前回合，追加新的方向</small></button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export function ProjectCardHighlight({ text, pastes, corrections = [] }: { text: string; pastes: CollapsedPaste[]; corrections?: Correction[] }) {
  let cursor = 0
  const parts: ReactNode[] = []
  const ranges = [
    ...pastes.map((paste) => ({ start: paste.start, end: paste.end, label: paste.label, original: undefined as string | undefined, className: paste.origin?.kind === 'project-doc' ? 'composer-project-label' : 'composer-reference-label' })),
    ...corrections.map((edit) => ({ start: edit.start, end: edit.end, label: edit.after, original: edit.before, className: 'composer-corrected-text' })),
  ].sort((a, b) => a.start - b.start || a.end - b.end)
  for (const range of ranges) {
    if (range.start < cursor || text.slice(range.start, range.end) !== range.label) continue
    parts.push(text.slice(cursor, range.start))
    parts.push(<span key={range.start + '-' + range.end} className={range.className} data-correction-original={range.original}>{range.label}</span>)
    cursor = range.end
  }
  return <>{parts}{text.slice(cursor)}{'\n'}</>
}

function commandSuggestions(query: string, models: CodexModel[], selectedModel: CodexModel | null, claudeModels: ClaudeModel[], selectedClaudeModel: ClaudeModel | null, provider: 'codex' | 'claude'): ComposerSuggestion[] {
  const separator = query.indexOf(' ')
  if (separator < 0) {
    const normalized = query.toLocaleLowerCase()
    return [
      { name: 'new', detail: '新建会话', complete: true },
      { name: 'reset', detail: '清空当前会话并开始新会话', complete: true },
      { name: 'handover', detail: '生成交接文档并开启新会话', complete: true },
      { name: 'model', detail: '选择当前会话模型', complete: false },
      ...(provider === 'codex' ? [
        { name: 'reasoning', detail: '选择推理强度', complete: false },
        { name: 'permissions', detail: '选择审批策略', complete: false },
      ] : selectedClaudeModel?.supportedEffortLevels.length ? [{ name: 'reasoning', detail: '选择 Claude 推理强度', complete: false }] : []),
      { name: 'raw', detail: '切换原始 Markdown 显示', complete: true },
    ].filter((command) => command.name.includes(normalized)).map((command) => ({
      kind: 'command',
      name: command.name,
      detail: command.detail,
      replacement: `/${command.name}${command.complete ? '' : ' '}`,
      complete: command.complete,
    }))
  }

  const name = query.slice(0, separator)
  const argument = query.slice(separator + 1).trim().toLocaleLowerCase()
  if (name === 'model') return provider === 'claude'
    ? claudeModels
      .filter((model) => !argument || model.value.toLocaleLowerCase().includes(argument) || model.displayName.toLocaleLowerCase().includes(argument))
      .map((model) => ({ kind: 'command', name: model.displayName, detail: model.description, replacement: `/model ${model.value}`, complete: true }))
    : models
      .filter((model) => !argument || model.model.toLocaleLowerCase().includes(argument) || model.displayName.toLocaleLowerCase().includes(argument))
      .map((model) => ({ kind: 'command', name: model.displayName, detail: model.description, replacement: `/model ${model.model}`, complete: true }))
  if (name === 'reasoning') return provider === 'claude'
    ? (selectedClaudeModel?.supportedEffortLevels ?? [])
      .filter((effort) => !argument || effort.toLocaleLowerCase().includes(argument))
      .map((effort) => ({ kind: 'command', name: effort, detail: 'Claude 推理强度', replacement: `/reasoning ${effort}`, complete: true }))
    : (selectedModel?.supportedReasoningEfforts ?? [])
      .filter((effort) => !argument || effort.reasoningEffort.toLocaleLowerCase().includes(argument))
      .map((effort) => ({ kind: 'command', name: effort.reasoningEffort, detail: effort.description, replacement: `/reasoning ${effort.reasoningEffort}`, complete: true }))
  if (name === 'permissions' && provider === 'codex') return [
    { value: 'on-request', label: 'On request' },
    { value: 'untrusted', label: 'Untrusted' },
    { value: 'never', label: 'Never' },
  ].filter((policy) => !argument || policy.value.includes(argument) || policy.label.toLocaleLowerCase().includes(argument))
    .map((policy) => ({ kind: 'command', name: policy.label, detail: `审批策略：${policy.value}`, replacement: `/permissions ${policy.value}`, complete: true }))
  return []
}

function attachmentFromPath(path: string): ComposerAttachment {
  const name = path.split(/[\\/]/).pop() || path
  return { path, name, kind: isSupportedImagePath(name) ? 'image' : 'file' }
}

export function ContextRing({ usage, provider }: { usage: ThreadTokenUsage | null; provider: 'codex' | 'claude' }) {
  const windowSize = usage?.modelContextWindow ?? null
  const used = usage?.contextTokens ?? usage?.last.totalTokens ?? null
  const percent = windowSize && used !== null ? Math.min(100, Math.max(0, (used / windowSize) * 100)) : 0
  const circumference = 2 * Math.PI * 9
  const dashOffset = circumference * (1 - percent / 100)
  const tone = percent >= 90 ? 'danger' : percent >= 75 ? 'warning' : ''
  const label = windowSize && used !== null ? `上下文已使用 ${formatTokens(used)} / ${formatTokens(windowSize)} tokens（${Math.round(percent)}%）` : `等待${provider === 'claude' ? ' Claude' : ' App Server'} 提供上下文窗口用量`
  return (
    <span className={`context-ring ${tone}`} aria-label={label}>
      <svg viewBox="0 0 24 24" aria-hidden>
        <circle className="context-ring-track" cx="12" cy="12" r="9" />
        <circle className="context-ring-progress" cx="12" cy="12" r="9" strokeDasharray={circumference} strokeDashoffset={dashOffset} />
      </svg>
      <span className="context-ring-tooltip" role="tooltip">{label}</span>
    </span>
  )
}

function formatTokens(value: number): string {
  if (value < 1_000) return String(Math.round(value))
  if (value < 1_000_000) return `${Math.round(value / 1_000)}K`
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}
