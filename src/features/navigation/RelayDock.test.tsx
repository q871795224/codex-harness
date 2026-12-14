// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Thread } from '../../core/domain/codex'
import { RelayDock } from './RelayDock'
afterEach(cleanup)

const make = (id: string, extra: Partial<Thread> = {}): Thread => ({ id, name: id, preview: '', cwd: '/repo', createdAt: 1, updatedAt: 1, recencyAt: 1,
  status: { type: 'idle' }, ephemeral: false, canAcceptDirectInput: false, ...extra })

it('opens Codex subagents and shows the return link, resolved settings, and observed token usage', () => {
  const parent = make('parent')
  const child = make('child')
  const props = { threads: [parent, child], threadStates: {}, workingThreadIds: {}, onOpen: vi.fn(), onOpenAgent: vi.fn() }
  const { rerender } = render(<RelayDock {...props} current={parent}
    nativeAgents={[{ id: 'child', title: 'root/reviewer', status: 'running', model: 'gpt-6.2-sol', effort: 'medium', tokens: 123 }]} />)
  expect(screen.getByText('子 Agent 1')).toBeTruthy()
  expect(screen.getByText('gpt-6.2-sol · medium · 123 tok')).toBeTruthy()
  fireEvent.click(screen.getByTitle('root/reviewer'))
  expect(props.onOpenAgent).toHaveBeenLastCalledWith('child')
  rerender(<RelayDock {...props} current={child} nativeParentId="parent" />)
  fireEvent.click(screen.getByText('返回主会话'))
  expect(props.onOpenAgent).toHaveBeenLastCalledWith('parent')
})

it('lists children with unread state in a relay and jumps back from a child', () => {
  const relay = make('relay', { name: '发布协调', harnessRelay: true })
  const child = make('child', { name: 'ADR 发布单', harnessRelayParent: 'relay' })
  const threads = [relay, child, make('plain')]
  const onOpen = vi.fn()
  const { rerender, container } = render(<RelayDock current={relay} threads={threads} threadStates={{ child: { threadId: 'child', lastReadAt: null, badge: 'success' } }} workingThreadIds={{}} onOpen={onOpen} />)
  expect(screen.getByText('子会话 1')).toBeTruthy()
  expect(screen.getByLabelText('有新回复')).toBeTruthy()
  fireEvent.click(screen.getByText('ADR 发布单'))
  expect(onOpen).toHaveBeenLastCalledWith('child')
  rerender(<RelayDock current={child} threads={threads} threadStates={{}} workingThreadIds={{}} onOpen={onOpen} />)
  fireEvent.click(screen.getByTitle('返回路由会话：发布协调'))
  expect(onOpen).toHaveBeenLastCalledWith('relay')
  rerender(<RelayDock current={threads[2]} threads={threads} threadStates={{}} workingThreadIds={{}} onOpen={onOpen} />)
  expect(container.querySelector('.relay-dock')).toBeNull()
})

it('keeps full long titles and the parent status when navigating back', () => {
  const parentTitle = '发布协调：这是一个超过二十四个字符的父会话标题，悬停仍应显示全名'
  const childTitle = '子任务：这是一个超过二十四个字符的子会话标题，悬停仍应显示全名'
  const relay = make('relay', { name: parentTitle, harnessRelay: true })
  const child = make('child', { name: childTitle, harnessRelayParent: relay.id })
  const props = { threads: [relay, child], threadStates: {}, workingThreadIds: { relay: true }, onOpen: vi.fn() }
  const { rerender } = render(<RelayDock {...props} current={relay} />)
  expect(screen.getByTitle(childTitle).textContent).toContain(childTitle)
  fireEvent.click(screen.getByTitle(childTitle))
  expect(props.onOpen).toHaveBeenLastCalledWith(child.id)
  rerender(<RelayDock {...props} current={child} />)
  expect(screen.getByText('返回路由会话')).toBeTruthy()
  expect(screen.getByLabelText('运行中')).toBeTruthy()
  expect(screen.getByTitle(`返回路由会话：${parentTitle}`).textContent).toContain(parentTitle)
  fireEvent.click(screen.getByTitle(`返回路由会话：${parentTitle}`))
  expect(props.onOpen).toHaveBeenLastCalledWith(relay.id)
})
