import { useEffect, useState, useSyncExternalStore, type ComponentProps, type CSSProperties } from 'react'
import { BookOpen, Bot, CalendarDays, ListChecks, Plus, Settings2 } from 'lucide-react'
import { BrandRow } from '../navigation/BrandRow'
import { MemberEditor } from '../teams/TeamWorkspace'
import type { TeamMode } from '../teams/TeamMode'
import '../teams/TeamMode.css'
import type { AgentMember } from '../../core/teams/types'
import { localDay, matchingEntry, policies, type Routine } from './model'
import type { Workbench as Controller } from './useWorkbench'
import { Study } from './Study'
import './workbench.css'

const pages = { today: '今天', tasks: '我的任务', agents: '我的 Agent', study: '学习' }
type Page = keyof typeof pages
type Props = Pick<
  ComponentProps<typeof TeamMode>,
  'service' | 'workspaces' | 'initialWorkspace' | 'onSwitchView' | 'sidebarWidth' | 'onSettings'
> & { bench: Controller }
export function Workbench(props: Props) {
  const { bench, service, workspaces, initialWorkspace } = props
  const { state, error } = useSyncExternalStore(service.subscribe, service.snapshot)
  const { library, change, busy } = bench
  const [today, setToday] = useState(localDay)
  useEffect(() => {
    const update = () => setToday(localDay())
    const timer = window.setInterval(update, 60000)
    window.addEventListener('focus', update)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', update)
    }
  }, [])
  const [page, setPage] = useState<Page>('today')
  const study = workspaces.find((w) => w.root === bench.studyRoot)
  const [chatRoot, setChatRoot] = useState('')
  const workspace =
    workspaces.find((w) => w.root === chatRoot) ??
    study ??
    workspaces.find((w) => w.root === initialWorkspace) ??
    workspaces[0]
  const labels = new Map(workspaces.map((w) => [w.root, w.name]))
  const root = workspace?.root ?? ''
  const cwd = workspace?.checkoutRoot || root
  const [member, setMember] = useState('')
  const [editor, setEditor] = useState<AgentMember>()
  const [draft, setDraft] = useState<Routine>()
  const [taskId, setTaskId] = useState('')
  const [message, setMessage] = useState('')
  const agents = state.members.filter((m) => !m.archived)
  const active = state.members.find((m) => m.id === member)
  const tasks = library.tasks.filter((t) => labels.has(t.root))
  const current = tasks.find((t) => t.id === taskId)
  const history = library.entries.filter(
    (e) => labels.has(e.root) && (!member || e.member === member) && (!current || e.routine === current.id),
  )
  function navigate(next: Page) {
    setPage(next)
    setChatRoot('')
    setMember('')
    setEditor(undefined)
    setDraft(undefined)
    setTaskId('')
    setMessage('')
  }
  function newTask() {
    navigate('tasks')
    setDraft({ id: crypto.randomUUID(), root, member: member || agents[0]?.id || '', name: '', prompt: '', policy: 'daily' })
  }
  function newAgent() {
    navigate('agents')
    setEditor({
      id: crypto.randomUUID(),
      name: '',
      description: '',
      instructions: '',
      provider: 'codex',
      model: '',
      effort: '',
      skills: [],
      access: 'read-only',
      archived: false,
    })
  }
  function launch(task: Routine) {
    const agent = agents.find((a) => a.id === task.member)
    if (agent) void bench.start(task.root, agent, task.prompt, task.name, task)
  }
  const nav = (id: Page, Icon: typeof Bot) => (
    <button className={'thread-row ' + (page === id ? 'selected' : '')} onClick={() => navigate(id)}>
      <Icon size={16} />
      {pages[id]}
    </button>
  )
  return (
    <div className="team-mode" style={{ '--sidebar-width': props.sidebarWidth + 'px' } as CSSProperties}>
      <aside className="sidebar team-mode-sidebar">
        <BrandRow view="team" onSwitchView={props.onSwitchView} />
        <div className="new-chat-split">
          <button className="new-chat-button solo" disabled={!root || busy} onClick={agents.length ? newTask : newAgent}>
            <Plus size={16} />
            {agents.length ? '新建任务' : '新建 Agent'}
          </button>
        </div>
        <div className="team-mode-sidebar-content">
          <nav className="team-mode-nav">
            <section>
              {nav('today', CalendarDays)}
              {nav('tasks', ListChecks)}
              {nav('agents', Bot)}
              {study && nav('study', BookOpen)}
            </section>
            {!!agents.length && (
              <section>
                <h3 className="sidebar-section-heading">Agent</h3>
                {agents.map((a) => (
                  <button
                    key={a.id}
                    className={'thread-row ' + (member === a.id ? 'selected' : '')}
                    onClick={() => {
                      navigate('agents')
                      setMember(a.id)
                    }}
                  >
                    <Bot size={15} />
                    {a.name}
                  </button>
                ))}
              </section>
            )}
          </nav>
        </div>
        <footer className="sidebar-footer">
          <div className="settings-split">
            <button className="settings-toggle solo" onClick={props.onSettings}>
              <Settings2 size={16} />
              设置
            </button>
          </div>
        </footer>
      </aside>
      <main className="main-pane team-workspace team-mode-main">
        <header className="team-mode-header">
          <div className="team-mode-breadcrumb">
            {(active || editor || current || draft) && <button onClick={() => navigate(page)}>← 返回</button>}
            <strong>{editor ? 'Agent 配置' : draft ? '任务配置' : current?.name || active?.name || pages[page]}</strong>
            {page === 'today' && <span>{today}</span>}
            {page === 'study' && <span>{study?.name}</span>}
          </div>
          {page === 'agents' && !editor && (
            <button onClick={() => (active ? setEditor(active) : newAgent())}>{active ? '配置与记忆' : '新建 Agent'}</button>
          )}
        </header>
        {(bench.error || error) && (
          <p role="alert" className="team-error">
            {bench.error || error}
          </p>
        )}
        <div className="team-mode-body wb" key={page === 'study' ? study?.root : undefined}>
          {!root ? (
            <p>请先在会话视图添加工作区。</p>
          ) : page === 'study' ? (
            study ? (
              <Study bench={bench} agents={agents} root={study.root} cwd={study.checkoutRoot || study.root} />
            ) : (
              <p>学习工作区已隐藏或移除。</p>
            )
          ) : editor ? (
            <MemberEditor
              service={service}
              member={editor}
              cwd={cwd}
              saved={() => {
                setEditor(undefined)
                setMember(editor.id)
              }}
            />
          ) : draft ? (
            <form
              className="wb-form"
              onSubmit={(e) => {
                e.preventDefault()
                change({ ...library, tasks: [draft, ...library.tasks.filter((t) => t.id !== draft.id)] }, () =>
                  navigate('tasks'),
                )
              }}
            >
              <label>
                工作区
                <select
                  value={draft.root}
                  disabled={library.tasks.some((t) => t.id === draft.id)}
                  onChange={(e) => setDraft({ ...draft, root: e.target.value })}
                >
                  {workspaces.map((w) => (
                    <option key={w.root} value={w.root}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                任务名称
                <input
                  required
                  maxLength={100}
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              <label>
                Agent
                <select required value={draft.member} onChange={(e) => setDraft({ ...draft, member: e.target.value })}>
                  <option value="">请选择</option>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                会话方式
                <select
                  value={draft.policy}
                  onChange={(e) => setDraft({ ...draft, policy: e.target.value as Routine['policy'] })}
                >
                  {Object.entries(policies).map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                首次发送的消息
                <textarea
                  required
                  rows={6}
                  placeholder="开始今天的学习"
                  value={draft.prompt}
                  onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
                />
              </label>
              <small>点击开始时才会创建会话。配置变更只对新会话生效。</small>
              <button
                className="primary"
                disabled={busy || !draft.name.trim() || !draft.prompt.trim() || !agents.some((a) => a.id === draft.member)}
              >
                保存任务
              </button>
            </form>
          ) : page === 'agents' && !active ? (
            <div className="wb-grid">
              {state.members.map((a) => (
                <button key={a.id} className="wb-tile" onClick={() => setMember(a.id)}>
                  <strong>{a.name}</strong>
                  <small>{a.archived ? '已归档' : a.description || a.provider}</small>
                </button>
              ))}
            </div>
          ) : (
            <>
              {active && (
                <div className="wb-form">
                  <p>{active.description || active.instructions}</p>
                  <label>
                    聊天工作区
                    <select value={root} onChange={(e) => setChatRoot(e.target.value)}>
                      {workspaces.map((w) => (
                        <option key={w.root} value={w.root}>
                          {w.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <textarea
                    rows={3}
                    aria-label="发给 Agent"
                    placeholder="输入消息，开始独立会话"
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                  />
                  <div>
                    <button
                      className="primary"
                      disabled={busy || !message.trim() || active.archived}
                      onClick={() => bench.start(root, active, message, active.name)}
                    >
                      开始聊天
                    </button>{' '}
                    <button disabled={active.archived} onClick={newTask}>
                      新建关联任务
                    </button>
                  </div>
                </div>
              )}
              <h3>{current ? '任务设置' : active ? '关联任务' : '任务'}</h3>
              {current && (
                <div className="wb-row">
                  <p>{current.prompt}</p>
                  <button onClick={() => setDraft(current)}>编辑</button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      change({ ...library, tasks: library.tasks.filter((t) => t.id !== current.id) }, () =>
                        navigate('tasks'),
                      )
                    }
                  >
                    移除任务并保留会话
                  </button>
                </div>
              )}
              <div className="wb-grid">
                {tasks
                  .filter((t) => (!active || t.member === member) && (!current || t.id === current.id))
                  .map((t) => {
                    const agent = agents.find((a) => a.id === t.member)
                    const resume = matchingEntry(library.entries, t, today)
                    return (
                      <article className="wb-tile" key={t.id}>
                        <strong>{t.name}</strong>
                        <small>
                          {labels.get(t.root)} · {agent?.name || 'Agent 不可用'} · {policies[t.policy]}
                        </small>
                        <div>
                          <button className="primary" disabled={!agent || busy} onClick={() => launch(t)}>
                            {resume ? '继续' : '开始'}
                          </button>{' '}
                          {!current && (
                            <button
                              onClick={() => {
                                navigate('tasks')
                                setTaskId(t.id)
                              }}
                            >
                              详情与历史
                            </button>
                          )}
                        </div>
                      </article>
                    )
                  })}
              </div>
              {!tasks.length && !active && (
                <p>
                  从一个常用的任务开始。
                  {agents.length ? (
                    <button onClick={newTask}>新建任务</button>
                  ) : (
                    <button onClick={newAgent}>创建第一个 Agent</button>
                  )}
                </p>
              )}
              <h3>{current || active ? '历史会话' : '最近会话'}</h3>
              {!history.length && <small>开始聊天后，会话将显示在这里。</small>}
              {history.map((e) => (
                <button key={e.id} className="wb-row" disabled={busy} onClick={() => bench.open(e.id)}>
                  <span>
                    {bench.names.get(e.id) || e.title}
                    {e.failed && ' · 发送失败'}
                  </span>
                  <small>
                    {labels.get(e.root)} · {state.members.find((a) => a.id === e.member)?.name} · {e.day}
                  </small>
                </button>
              ))}
            </>
          )}
        </div>
      </main>
    </div>
  )
}
