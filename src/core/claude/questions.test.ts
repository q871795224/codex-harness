import { expect, it } from 'vitest'
import { approvalRequestFromEvent, approvalRequestFromSnapshot } from './approvalState'
import { claudeQuestionAnswer } from './questions'
const input = { questions: [
  { question: '选择方案？', header: '方案', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] },
  { question: '选择范围？', header: '范围', multiSelect: true, options: [{ label: 'C', description: '' }, { label: 'D', description: '' }] },
] }
const pending = { requestId: 'question', sessionId: 'claude:1', turnId: 'turn', toolName: 'AskUserQuestion', input, suggestions: [] }
const request = approvalRequestFromSnapshot(pending)
it('normalizes live and reconnected Claude questions to the shared form without treating them as approvals', () => {
  expect(approvalRequestFromEvent({ method: 'approval/requested', params: pending })).toEqual(request)
  expect(request).toMatchObject({ method: 'claude/tool/requestUserInput', params: { turnId: 'turn', questions: [
    { id: 'question-0', question: '选择方案？', isOther: true }, { id: 'question-1', multiSelect: true, isOther: true },
  ] } })
})
it('maps shared answers back to Claude question strings and retains native input', () => {
  expect(claudeQuestionAnswer(request, { answers: {
    'question-0': { answers: ['A'] }, 'question-1': { answers: ['C', 'D', '补充'] },
  } })).toEqual({ allow: true, input: { ...input, answers: { '选择方案？': 'A', '选择范围？': 'C, D, 补充' } } })
  expect(claudeQuestionAnswer(request, { answers: {} })).toEqual({ allow: false })
})
it('rejects partial, malformed and multiple answers to a single-choice question', () => {
  for (const answers of [null, { answers: [] }, { answers: { 'question-0': { answers: ['A'] } } },
    { answers: { 'question-0': { answers: ['A', 'B'] }, 'question-1': { answers: ['C'] } } },
    { answers: { 'question-0': { answers: ['A'] }, 'question-1': { answers: [' '] } } }]) {
    expect(() => claudeQuestionAnswer(request, answers)).toThrow()
  }
})
