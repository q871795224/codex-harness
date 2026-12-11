import type { ApprovalRequest, JsonObject } from '../domain/codex'
import { parseUserInputQuestions, type UserInputResponse } from '../domain/userInput'

export const CLAUDE_QUESTION_METHOD = 'claude/tool/requestUserInput'

export function claudeQuestions(input: JsonObject): JsonObject[] {
  return Array.isArray(input.questions) ? input.questions.flatMap((value, index) => {
    if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.question !== 'string') return []
    return [{ ...value, id: `question-${index}`, isOther: true }]
  }) : []
}

/** The shared card identifies questions by index; Claude keys answers by question text. */
export function claudeQuestionAnswer(request: ApprovalRequest, response: unknown): { allow: boolean; input?: JsonObject } {
  if (!response || typeof response !== 'object' || !('answers' in response)
    || !response.answers || typeof response.answers !== 'object' || Array.isArray(response.answers)) throw new Error('无效的 Claude 问题回答')
  const supplied = (response as UserInputResponse).answers
  if (!Object.keys(supplied).length) return { allow: false }
  const questions = parseUserInputQuestions(request.params)
  if (!questions.length) throw new Error('Claude 问题已不可用')
  const answers: Record<string, string> = Object.create(null)
  for (const question of questions) {
    const values = supplied[question.id]?.answers
    if (!Array.isArray(values) || !values.length || (!question.multiSelect && values.length !== 1)
      || values.some(value => typeof value !== 'string' || !value.trim())) throw new Error('请回答所有问题')
    answers[question.question] = values.map(value => value.trim()).join(', ')
  }
  return { allow: true, input: { ...(request.params.input as JsonObject ?? {}), answers } }
}
