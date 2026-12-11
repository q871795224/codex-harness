// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest } from '../../core/domain/codex'
import { UserInputRequestCard } from './UserInputRequestCard'

const runtime = vi.hoisted(() => ({ openExternalUrl: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../../core/runtime/bridge', () => ({ runtime }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function request(params: Record<string, unknown> = {}): ApprovalRequest {
  return {
    id: 'request-1',
    method: 'item/tool/requestUserInput',
    threadId: 'thread-1',
    params: {
      questions: [
        {
          id: 'approach',
          header: '方案',
          question: '你希望怎么处理？',
          options: [
            { label: '轻量修改', description: '只改必要代码' },
            { label: '完整实现', description: '覆盖完整交互' },
          ],
          isOther: true,
        },
        { id: 'token', header: '凭据', question: '输入一次性 Token', isSecret: true },
      ],
      ...params,
    },
  }
}

function card() {
  return screen.getByRole('article', { name: /问题 \d+ \/ \d+/ })
}

describe('UserInputRequestCard', () => {
  it('opens bare URLs and Markdown links externally without answering the question', () => {
    const onAnswer = vi.fn()
    render(<UserInputRequestCard request={request({ questions: [{
      id: 'approval', header: '审批',
      question: '请审批：https://example.com/tickets/123。 也可查看[审批说明](https://example.com/help)。',
    }] })} sendShortcut="mod-enter" onAnswer={onAnswer} />)

    const url = screen.getByRole('link', { name: 'https://example.com/tickets/123' })
    expect(url.getAttribute('href')).toBe('https://example.com/tickets/123')
    expect(fireEvent.click(url)).toBe(false)
    fireEvent.click(screen.getByRole('link', { name: '审批说明' }))
    expect(runtime.openExternalUrl.mock.calls).toEqual([
      ['https://example.com/tickets/123'], ['https://example.com/help'],
    ])
    expect(onAnswer).not.toHaveBeenCalled()
  })

  it('opens a SeaTalk conversation without submitting an answer', () => {
    const href = 'seatalk://conversation?v=1&owner_id=123&target_type=group&target_id=456&message_id=000000009d2c9290'
    const onAnswer = vi.fn()
    render(<UserInputRequestCard request={request({ questions: [{
      id: 'review', header: '确认', question: `先查看[群聊分支](${href})再确认。`,
    }] })} sendShortcut="mod-enter" onAnswer={onAnswer} />)
    const link = screen.getByRole('link', { name: '群聊分支' })
    expect(link.getAttribute('href')).toBe(href)
    expect(fireEvent.click(link)).toBe(false)
    expect(runtime.openExternalUrl).toHaveBeenCalledWith(href)
    expect(onAnswer).not.toHaveBeenCalled()
  })

  it('does not turn unsafe links or raw HTML into navigation', () => {
    render(<UserInputRequestCard request={request({ questions: [{
      id: 'unsafe', header: '安全',
      question: '[危险链接](javascript:alert%281%29) <a href="https://example.com">HTML</a>',
    }] })} sendShortcut="mod-enter" onAnswer={vi.fn()} />)
    expect(screen.queryByRole('link')).toBeNull()
    expect(runtime.openExternalUrl).not.toHaveBeenCalled()
  })

  it('shows one question at a time and navigates with buttons and arrow keys', () => {
    render(<UserInputRequestCard request={request()} sendShortcut="mod-enter" onAnswer={vi.fn()} />)

    expect(screen.getByRole('heading', { name: '你希望怎么处理？' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: '输入一次性 Token' })).toBeNull()
    expect(screen.getByRole('button', { name: '上一题' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '下一题' }))
    expect(screen.getByRole('heading', { name: '输入一次性 Token' })).toBeTruthy()
    fireEvent.keyDown(card(), { key: 'ArrowLeft' })
    expect(screen.getByRole('heading', { name: '你希望怎么处理？' })).toBeTruthy()
  })

  it('uses number keys to choose and advance, but requires manual submission on the last question', async () => {
    const serverRequest = request({
      questions: [
        { id: 'first', header: '一', question: '第一个问题？', options: [{ label: '甲' }, { label: '乙' }] },
        { id: 'second', header: '二', question: '第二个问题？', options: [{ label: '丙' }, { label: '丁' }] },
        { id: 'third', header: '三', question: '第三个问题？', options: [{ label: '戊' }, { label: '己' }] },
      ],
    })
    const onAnswer = vi.fn()
    render(<UserInputRequestCard request={serverRequest} sendShortcut="mod-enter" onAnswer={onAnswer} />)

    fireEvent.keyDown(card(), { key: '2' })
    expect(screen.getByRole('heading', { name: '第二个问题？' })).toBeTruthy()
    fireEvent.keyDown(card(), { key: '1' })
    expect(screen.getByRole('heading', { name: '第三个问题？' })).toBeTruthy()
    fireEvent.keyDown(card(), { key: '2' })
    expect(onAnswer).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: '提交回答' }) as HTMLButtonElement).disabled).toBe(false)

    fireEvent.keyDown(card(), { key: 'Enter', ctrlKey: true })
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(serverRequest, {
      answers: {
        first: { answers: ['乙'] },
        second: { answers: ['丙'] },
        third: { answers: ['己'] },
      },
    }))
  })

  it('starts freeform answers at one row and allows Shift+Enter without submitting', () => {
    const onAnswer = vi.fn()
    render(<UserInputRequestCard request={request({ questions: [{ id: 'free', header: '说明', question: '补充说明？' }] })} sendShortcut="mod-enter" onAnswer={onAnswer} />)
    const field = screen.getByLabelText('说明回答') as HTMLTextAreaElement
    expect(field.rows).toBe(1)
    fireEvent.change(field, { target: { value: '第一行' } })
    expect(fireEvent.keyDown(field, { key: 'Enter', shiftKey: true })).toBe(true)
    expect(onAnswer).not.toHaveBeenCalled()
  })

  it('uses a multiline field for a custom answer and keeps secret answers masked', async () => {
    const serverRequest = request()
    const onAnswer = vi.fn()
    render(<UserInputRequestCard request={serverRequest} sendShortcut="mod-enter" onAnswer={onAnswer} />)

    const custom = screen.getByLabelText('方案的其他回答') as HTMLTextAreaElement
    expect(custom.tagName).toBe('TEXTAREA')
    expect(custom.rows).toBe(1)
    fireEvent.change(custom, { target: { value: '保留现有接口' } })
    fireEvent.click(screen.getByRole('button', { name: '下一题' }))
    const secret = screen.getByLabelText('凭据回答') as HTMLInputElement
    expect(secret.type).toBe('password')
    fireEvent.change(secret, { target: { value: 'temporary-token' } })
    fireEvent.click(screen.getByRole('button', { name: '提交回答' }))

    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(serverRequest, {
      answers: {
        approach: { answers: ['保留现有接口'] },
        token: { answers: ['temporary-token'] },
      },
    }))
  })

  it('can skip a request even when its questions cannot be displayed', async () => {
    const onAnswer = vi.fn()
    render(<UserInputRequestCard request={request({ questions: [] })} sendShortcut="mod-enter" onAnswer={onAnswer} />)
    expect(screen.getByText(/可以跳过/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '跳过' }))
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(expect.anything(), { answers: {} }))
  })
})

it('uses the existing question card for multiple choices and other text without automatically advancing or submitting', async () => {
  const onAnswer = vi.fn().mockResolvedValue(undefined)
  const req = { ...request({ questions: [{ id: 'scope', header: '范围', question: '选择改动范围？', multiSelect: true, isOther: true,
    options: [{ label: '前端' }, { label: '后端' }, { label: '文档' }] }] }), method: 'claude/tool/requestUserInput' }
  render(<UserInputRequestCard request={req} sendShortcut="mod-enter" onAnswer={onAnswer} />)
  expect(screen.getByText('可多选')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '前端' }))
  fireEvent.click(screen.getByRole('button', { name: '后端' }))
  expect(screen.getByRole('button', { name: '前端' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: '前端' }))
  expect(screen.getByRole('button', { name: '前端' }).getAttribute('aria-pressed')).toBe('false')
  fireEvent.change(screen.getByLabelText('范围的其他回答'), { target: { value: '测试' } })
  expect(onAnswer).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '提交回答' }))
  await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(req, { answers: { scope: { answers: ['后端', '测试'] } } }))
})
