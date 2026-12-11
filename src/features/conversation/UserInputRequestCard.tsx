import type { DraftAnswer, QuestionAnswers } from '../../core/questions/drafts'
import type { QuestionNavigation } from '../../core/questions/types'
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import { ChevronLeft, ChevronRight, CircleHelp, LockKeyhole } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { MarkdownLink } from '../markdown/MarkdownLink'
import { markdownUrlTransform } from '../markdown/markdownUrlTransform'
import { remarkRepairCjkAutolink } from '../markdown/remarkRepairCjkAutolink'
import type { SendShortcut } from '../../core/domain/codex'
import type { ApprovalRequest } from '../../core/domain/codex'
import { matchesSendShortcut, type ComposerKeyEvent } from './composerInput'
import {
  buildUserInputResponse,
  emptyUserInputResponse,
  parseUserInputQuestions,
  type UserInputQuestion,
  type UserInputResponse,
} from './userInputRequest'

interface UserInputRequestCardProps {
  request: ApprovalRequest
  draftAnswers?: QuestionAnswers
  onDraftAnswer?: (id: string, answer: DraftAnswer) => void
  navigation?: QuestionNavigation | null
  sendShortcut: SendShortcut
  onAnswer: (request: ApprovalRequest, response: UserInputResponse) => void | Promise<void>
}

export function UserInputRequestCard({ request, sendShortcut, onAnswer, draftAnswers, onDraftAnswer, navigation }: UserInputRequestCardProps) {
  const questions = parseUserInputQuestions(request.params)
  const [localAnswers, setAnswers] = useState<Record<string, DraftAnswer>>({})
  const answers = draftAnswers ?? localAnswers
  const [submitError, setSubmitError] = useState(false)
  const [currentIndex, setCurrentIndex] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const cardRef = useRef<HTMLElement>(null)
  const otherInputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null)
  const previousIndex = useRef(currentIndex)
  const firstRender = useRef(true)
  const index = Math.min(currentIndex, Math.max(questions.length - 1, 0))
  const question = questions[index]

  useEffect(() => {
    if (!navigation) return
    const index = questions.findIndex(q => q.id === navigation.locator.question)
    if (index >= 0) setCurrentIndex(index)
    cardRef.current?.scrollIntoView?.({ block: 'center' })
    cardRef.current?.focus({ preventScroll: true })
  }, [navigation?.sequence])

  useEffect(() => {
    if (firstRender.current || previousIndex.current !== currentIndex) cardRef.current?.focus({ preventScroll: true })
    firstRender.current = false
    previousIndex.current = currentIndex
  }, [currentIndex])

  const values: Record<string, string | string[]> = {}
  for (const item of questions) {
    const answer = answers[item.id]
    if (!answer) continue
    if (item.multiSelect) {
      const selected = item.options.filter(option => answer.selected?.includes(option.label)).map(option => option.label)
      if (answer.other && answer.value.trim()) selected.push(answer.value.trim())
      if (selected.length) values[item.id] = selected
    } else if (item.options.length > 0 && !answer.other) {
      if (item.options.some((option) => option.label === answer.value)) values[item.id] = answer.value
    } else if (answer.value.trim()) {
      values[item.id] = answer.value
    }
  }
  const response = buildUserInputResponse(questions, values)

  const send = async (result: UserInputResponse) => {
    if (submitting) return
    setSubmitting(true)
    setSubmitError(false)
    try {
      await onAnswer(request, result)
    } catch {
      setSubmitError(true)
    } finally {
      setSubmitting(false)
    }
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (response) void send(response)
  }

  const updateAnswer = (questionId: string, answer: DraftAnswer) => {
    if (onDraftAnswer) onDraftAnswer(questionId, answer)
    else setAnswers((current) => ({ ...current, [questionId]: answer }))
  }

  const chooseOption = (selectedQuestion: UserInputQuestion, optionIndex: number) => {
    const option = selectedQuestion.options[optionIndex]
    if (!option) return
    if (selectedQuestion.multiSelect) {
      const previous = answers[selectedQuestion.id]
      const selected = previous?.selected ?? []
      updateAnswer(selectedQuestion.id, { value: previous?.value ?? '', other: previous?.other ?? false,
        selected: selected.includes(option.label) ? selected.filter(value => value !== option.label) : [...selected, option.label] })
      return
    }
    updateAnswer(selectedQuestion.id, { value: option.label, other: false })
    if (index < questions.length - 1) setCurrentIndex(index + 1)
  }

  const chooseOther = (selectedQuestion: UserInputQuestion) => {
    const currentAnswer = answers[selectedQuestion.id]
    updateAnswer(selectedQuestion.id, { ...currentAnswer, value: currentAnswer?.other ? currentAnswer.value : '', other: true })
    requestAnimationFrame(() => otherInputRef.current?.focus())
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const shortcutEvent: ComposerKeyEvent = {
      key: event.key,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      isComposing: event.nativeEvent.isComposing,
      keyCode: event.keyCode,
    }
    if (matchesSendShortcut(shortcutEvent, sendShortcut)) {
      event.preventDefault()
      if (response) void send(response)
      return
    }

    const textEntry = isTextEntryTarget(event.target)
    if (event.key === 'Enter' && textEntry && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault()
      return
    }
    if (!question || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (event.key === 'ArrowLeft' && index > 0) {
      if (textEntry && !isInputAtArrowBoundary(event.target, 'ArrowLeft')) return
      event.preventDefault()
      setCurrentIndex(index - 1)
      return
    }
    if (event.key === 'ArrowRight' && index < questions.length - 1) {
      if (textEntry && !isInputAtArrowBoundary(event.target, 'ArrowRight')) return
      event.preventDefault()
      setCurrentIndex(index + 1)
      return
    }
    if (textEntry) return
    if (/^[1-9]$/.test(event.key)) {
      const choiceIndex = Number(event.key) - 1
      if (choiceIndex < question.options.length) {
        event.preventDefault()
        chooseOption(question, choiceIndex)
      } else if (question.isOther && choiceIndex === question.options.length) {
        event.preventDefault()
        chooseOther(question)
      }
    }
  }

  const shortcutLabel = sendShortcut === 'enter' ? 'Enter' : '⌘ / Ctrl + Enter'

  return (
    <article
      ref={cardRef}
      className="approval-card user-input-card"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      aria-label={question ? `问题 ${index + 1} / ${questions.length}` : '会话提问'}
    >
      <div className="approval-icon user-input-icon"><CircleHelp size={17} /></div>
      <div className="approval-content user-input-content">
        {questions.length === 0 ? (
          <>
            <h3>无法读取这个问题</h3>
            <p className="user-input-unavailable">可以跳过后让会话继续。</p>
            <div className="approval-actions user-input-actions">
              <button type="button" className="deny" disabled={submitting} onClick={() => void send(emptyUserInputResponse())}>{submitting ? '跳过中…' : '跳过'}</button>
            </div>
          </>
        ) : question ? (
          <>
            <div className="user-input-card-head">
              <div className="user-input-question-title">
                <div className="user-input-question-meta">
                  <span>{question.header}</span>
                  {question.multiSelect && <span>可多选</span>}
                  {question.isSecret && <span className="user-input-secret"><LockKeyhole size={11} />敏感回答</span>}
                </div>
                <h3>
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm, remarkRepairCjkAutolink]}
                    allowedElements={['a']}
                    unwrapDisallowed
                    skipHtml
                    urlTransform={markdownUrlTransform}
                    components={{ a: ({ href, children }) => <MarkdownLink href={href}>{children}</MarkdownLink> }}
                  >{question.question}</ReactMarkdown>
                </h3>
              </div>
              <div className="user-input-question-nav" aria-label="问题导航">
                <button type="button" aria-label="上一题" title="上一题（←）" disabled={index === 0 || submitting} onClick={() => setCurrentIndex(index - 1)}>
                  <ChevronLeft size={15} />
                </button>
                <span aria-live="polite">{index + 1} / {questions.length}</span>
                <button type="button" aria-label="下一题" title="下一题（→）" disabled={index === questions.length - 1 || submitting} onClick={() => setCurrentIndex(index + 1)}>
                  <ChevronRight size={15} />
                </button>
              </div>
            </div>
            {submitError && <p role="alert">回答未发送，请重试。</p>}
            <form onSubmit={submit}>
              <QuestionField
                question={{ ...question, isOther: question.isOther || Boolean(answers[question.id]?.other) }}
                index={index}
                answer={answers[question.id]}
                disabled={submitting}
                otherInputRef={otherInputRef}
                onChange={(answer) => updateAnswer(question.id, answer)}
                onChooseOption={(optionIndex) => chooseOption(question, optionIndex)}
                onChooseOther={() => chooseOther(question)}
              />
              <div className="approval-actions user-input-actions">
                <button type="button" className="deny" disabled={submitting} onClick={() => void send(emptyUserInputResponse())}>跳过</button>
                <span className="user-input-shortcut-hint">{shortcutLabel} 提交</span>
                <button type="submit" className="approve" disabled={!response || submitting}>
                  {submitting ? '提交中…' : '提交回答'}
                </button>
              </div>
            </form>
          </>
        ) : null}
      </div>
    </article>
  )
}

function QuestionField({
  question,
  index,
  answer,
  disabled,
  otherInputRef,
  onChange,
  onChooseOption,
  onChooseOther,
}: {
  question: UserInputQuestion
  index: number
  answer?: DraftAnswer
  disabled: boolean
  otherInputRef: RefObject<HTMLInputElement | HTMLTextAreaElement>
  onChange: (answer: DraftAnswer) => void
  onChooseOption: (optionIndex: number) => void
  onChooseOther: () => void
}) {
  const fieldId = `user-input-${index}-${question.id}`
  const freeformOnly = question.options.length === 0

  return (
    <fieldset className="user-input-question">
      <legend className="user-input-field-legend">{question.header}回答</legend>
      {freeformOnly ? (
        <AnswerField secret={question.isSecret} id={fieldId} className="user-input-freeform"
          aria-label={`${question.header}回答`} value={answer?.value ?? ''} disabled={disabled}
          onChange={(value) => onChange({ ...answer, value, other: true })} />
      ) : (
        <div className="user-input-options" role="group" aria-label={`${question.header}选项`}>
          {question.options.map((option, optionIndex) => (
            <button
              key={option.label}
              type="button"
              className={`user-input-option${(question.multiSelect ? answer?.selected?.includes(option.label) === true : answer?.value === option.label && !answer.other) ? ' selected' : ''}`}
              aria-pressed={(question.multiSelect ? answer?.selected?.includes(option.label) === true : answer?.value === option.label && !answer.other)}
              disabled={disabled}
              onClick={() => onChooseOption(optionIndex)}
            >
              <span className="user-input-option-number" aria-hidden="true">{optionIndex < 9 ? optionIndex + 1 : ''}</span>
              <span className="user-input-option-copy">
                <strong>{option.label}</strong>
                {option.description && <small>{option.description}</small>}
              </span>
            </button>
          ))}
          {question.isOther && (
            <div className={`user-input-option user-input-other${answer?.other ? ' selected' : ''}`}>
              <span className="user-input-option-number" aria-hidden="true">{question.options.length < 9 ? question.options.length + 1 : ''}</span>
              <label className="user-input-other-label" htmlFor={`${fieldId}-other`}>其他</label>
              <AnswerField secret={question.isSecret} inputRef={otherInputRef} id={`${fieldId}-other`}
                className="user-input-other-field" aria-label={`${question.header}的其他回答`}
                placeholder="填写自己的答案" value={answer?.other ? answer.value : ''} disabled={disabled}
                onFocus={onChooseOther} onChange={(value) => onChange({ ...answer, value, other: true })} />
            </div>
          )}
        </div>
      )}
    </fieldset>
  )
}

function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'))
}

function isInputAtArrowBoundary(target: EventTarget | null, key: 'ArrowLeft' | 'ArrowRight'): boolean {
  if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLTextAreaElement)) return false
  if (key === 'ArrowLeft') return target.selectionStart === 0 && target.selectionEnd === 0
  return target.selectionStart === target.value.length && target.selectionEnd === target.value.length
}

function AnswerField({ secret, inputRef, onChange, ...props }: {
  secret: boolean
  inputRef?: RefObject<HTMLInputElement | HTMLTextAreaElement>
  id: string
  className: string
  'aria-label': string
  placeholder?: string
  value: string
  disabled: boolean
  onFocus?: () => void
  onChange: (value: string) => void
}) {
  const localRef = useRef<HTMLTextAreaElement | null>(null)
  useLayoutEffect(() => {
    const field = localRef.current
    if (!field) return
    field.style.height = '0px'
    field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`
  }, [props.value])
  return secret
    ? <input {...props} ref={inputRef as RefObject<HTMLInputElement>} type="password" autoComplete="new-password" onChange={event => onChange(event.target.value)} />
    : <textarea {...props} ref={(field) => { localRef.current = field; if (inputRef) (inputRef as { current: HTMLInputElement | HTMLTextAreaElement | null }).current = field }} rows={1} autoComplete="off" onChange={event => onChange(event.target.value)} />
}
