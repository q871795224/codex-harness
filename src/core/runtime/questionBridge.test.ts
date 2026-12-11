import { expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { runtime } from './bridge'
vi.mock('@tauri-apps/api/core', () => ({invoke:vi.fn(async()=>null)}))
it('uses typed native commands without submitting answers or turns', async()=>{
  const locator={thread:'t',turn:'turn',request:'7',kind:'tool' as const,question:'q',revision:'a'.repeat(64)}
  await runtime.openSessionLink('codex-harness://session?thread=t')
  expect(invoke).toHaveBeenLastCalledWith('open_session_link',{url:'codex-harness://session?thread=t'})
  await runtime.drainQuestionLinks();expect(invoke).toHaveBeenLastCalledWith('drain_question_links')
  await runtime.pendingUserInput(locator);expect(invoke).toHaveBeenLastCalledWith('pending_user_input',{threadId:'t',turnId:'turn',requestId:'7'})
  const input={locator,title:'Session',question:'Choose',options:['A']}
  await runtime.sendQuestionNotification('http://127.0.0.1:8787','notify','self',input)
  expect(invoke).toHaveBeenLastCalledWith('send_question_notification',{baseUrl:'http://127.0.0.1:8787',account:'notify',targetId:'self',input})
  vi.mocked(invoke).mockRejectedValueOnce(new Error('offline'))
  await expect(runtime.sendQuestionNotification('http://127.0.0.1:8787','notify','self',input)).rejects.toThrow('offline')
})

it('validates Claude question navigation through its Provider and normalizes its native input', async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ requestId: 'q', sessionId: 'claude:1', turnId: 'turn', toolName: 'AskUserQuestion', suggestions: [],
    input: { questions: [{ question: 'Choose?', header: 'Choice', options: [{ label: 'A' }, { label: 'B' }] }] } })
  const result = await runtime.pendingUserInput({ thread: 'claude:1', turn: 'turn', request: 'q', kind: 'tool', question: 'question-0', revision: 'a'.repeat(64) })
  expect(invoke).toHaveBeenLastCalledWith('claude_runtime_request', { method: 'question/pending', params: { sessionId: 'claude:1', turnId: 'turn', requestId: 'q' } })
  expect(result).toMatchObject({ method: 'claude/tool/requestUserInput', params: { questions: [{ id: 'question-0', question: 'Choose?' }] } })
})
