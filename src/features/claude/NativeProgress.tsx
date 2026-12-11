import { useContext, useState } from 'react'
import { Bot, Check, ChevronDown, ChevronRight, Circle, CircleDot, ListChecks } from 'lucide-react'
import { object } from '../../core/claude/nativeProgress'
import type { ThreadItem, TurnPlanStep } from '../../core/domain/codex'
import { NativeAgentContext } from './nativeAgentContext'

export function NativePlan({ steps }: { steps: TurnPlanStep[] }) {
  const [open, setOpen] = useState(true)
  if (!steps.length) return null
  return <section className="process-group native-plan" aria-label="执行计划">
    <button type="button" className="process-group-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      <ListChecks size={14} /><span className="process-group-title">执行计划</span>
      <small>已完成 {steps.filter(step => step.status === 'completed').length}/{steps.length}</small>
      {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
    </button>
    {open && <ol className="native-plan-steps">{steps.map((step, index) => <li key={index} data-status={step.status}>
      {step.status === 'completed' ? <Check size={14} /> : step.status === 'inProgress' ? <CircleDot size={14} /> : <Circle size={14} />}
      <span>{step.step}</span>{step.status === 'inProgress' && <small>进行中</small>}
    </li>)}</ol>}
  </section>
}
export const agentStatusLabel = { running: '运行中', completed: '已完成', failed: '失败', stopped: '已停止', unknown: '历史记录' }
export function NativeAgentEntry({ item }: { item: ThreadItem }) {
  const { agents, open } = useContext(NativeAgentContext)
  const agent = agents.find(a => a.toolUseId === item.id)
  const description = object(item.claudeInput).description
  return <article className="tool-card native-agent-entry">
    <Bot size={15} /><span>{agent?.title || (typeof description === 'string' ? description : '子 Agent')}<small>{agent ? agentStatusLabel[agent.status] : item.status === 'inProgress' ? '正在启动' : '执行记录'}</small></span>
    {agent && <button type="button" className="header-action native-agent-action" onClick={() => open(agent.id)}>进入</button>}
  </article>
}
