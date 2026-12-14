import { createContext, useContext } from 'react'
import {
  BaseEdge, EdgeLabelRenderer, Handle, MarkerType, Position, ReactFlow, getBezierPath, getSmoothStepPath,
  type Edge, type EdgeProps, type Node, type NodeProps,
} from '@xyflow/react'
import { Repeat2 } from 'lucide-react'
import type { DispatchMode } from './RelayDispatchInspector'
import '@xyflow/react/dist/style.css'

export type RelayGraphRequest = 'parent' | 'callback' | DispatchMode

type PreviewProvider = {
  name: string
  alternate: string
  onSwitch: () => void
}

type RelayGraphNode = Node<{
  kind: 'input' | 'parent' | 'child'
  title: string
}, 'relay'>

type RelayGraphEdge = Edge<{
  label: string
  name: string
  controls: string
  active: boolean
  onSelect: () => void
}, 'request'>

const ProviderPreviews = createContext<{ parent: PreviewProvider; child: PreviewProvider; controls: string } | null>(null)

const nodes: RelayGraphNode[] = [
  { id: 'input', type: 'relay', position: { x: 0, y: 0 }, data: { kind: 'input', title: '用户输入' } },
  { id: 'parent', type: 'relay', position: { x: 0, y: 112 }, data: { kind: 'parent', title: '父会话' } },
  { id: 'child', type: 'relay', position: { x: 0, y: 264 }, data: { kind: 'child', title: '子会话' } },
]

function WorkflowNode({ data }: NodeProps<RelayGraphNode>) {
  const { kind, title } = data
  const previews = useContext(ProviderPreviews)
  const provider = kind === 'input' ? null : previews?.[kind]
  return <div className="relay-graph-node">
    <div className={`relay-graph-card relay-graph-card-${kind}`}>
      <strong>{title}</strong>
      {provider && <span>{provider.name}</span>}
      {provider && <button type="button" className="relay-graph-switch nodrag"
        aria-label={'切换' + title + '预览到 ' + provider.alternate} aria-controls={previews?.controls}
        title={'切换预览到 ' + provider.alternate} onClick={provider.onSwitch}>
        <Repeat2 aria-hidden="true" size={15} />
      </button>}
      {kind === 'parent' && <Handle id="callback" type="target" position={Position.Left} />}
      {kind === 'child' && <Handle id="callback" type="source" position={Position.Left} />}
    </div>
    {kind === 'child' && <small className="relay-graph-note">默认 SuperBot，fallback Codex</small>}
    {kind === 'input' && <Handle id="parent" type="source" position={Position.Bottom} />}
    {kind === 'parent' && <>
      <Handle id="parent" type="target" position={Position.Top} />
      <Handle id="first" type="source" position={Position.Bottom} style={{ left: '27%' }} />
      <Handle id="followUp" type="source" position={Position.Bottom} style={{ left: '73%' }} />
    </>}
    {kind === 'child' && <>
      <Handle id="first" type="target" position={Position.Top} style={{ left: '17%' }} />
      <Handle id="followUp" type="target" position={Position.Top} style={{ left: '83%' }} />
    </>}
  </div>
}

function WorkflowEdge(props: EdgeProps<RelayGraphEdge>) {
  const { id, data, markerEnd, style } = props
  const [path, x, y] = id === 'callback'
    ? getSmoothStepPath({ ...props, borderRadius: 18, offset: 44 })
    : getBezierPath(props)
  if (!data) return null

  return <>
    <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} interactionWidth={24} />
    <EdgeLabelRenderer>
      <button type="button" className="relay-graph-label nodrag nopan"
        style={{ left: x, top: y }}
        aria-label={data.name} aria-pressed={data.active} aria-controls={data.controls}
        onClick={data.onSelect}>{data.label}</button>
    </EdgeLabelRenderer>
  </>
}

const nodeTypes = { relay: WorkflowNode }
const edgeTypes = { request: WorkflowEdge }

export function RelayWorkflowGraph({ parent, child, firstLabel, firstTitle, followUpTitle, controls, selected, onSelect }: {
  parent: PreviewProvider
  child: PreviewProvider
  firstLabel: string
  firstTitle: string
  followUpTitle: string
  controls: string
  selected: RelayGraphRequest
  onSelect: (edge: RelayGraphRequest) => void
}) {
  function request(id: RelayGraphRequest, label: string, name: string): RelayGraphEdge {
    const active = id === selected
    const color = active ? 'var(--relay-active)' : 'var(--relay-wire)'
    return {
      id, type: 'request',
      source: id === 'parent' ? 'input' : id === 'callback' ? 'child' : 'parent',
      target: id === 'parent' || id === 'callback' ? 'parent' : 'child',
      sourceHandle: id,
      targetHandle: id,
      markerEnd: { type: MarkerType.ArrowClosed, width: 13, height: 13, color },
      style: {
        stroke: color, strokeWidth: active ? 2 : 1.5,
        ...(id === 'callback' ? { strokeDasharray: '5 4' } : {}),
      },
      data: { label, name, controls, active, onSelect: () => onSelect(id) },
    }
  }

  const edges = [
    request('parent', '首轮请求', '查看父会话首轮请求'),
    request('first', firstLabel, '查看 ' + firstTitle),
    request('followUp', '续派', '查看 ' + followUpTitle),
    request('callback', '回调', '查看子会话回调父会话'),
  ]

  return <ProviderPreviews.Provider value={{ parent, child, controls }}>
    <div className="relay-graph">
      <ReactFlow<RelayGraphNode, RelayGraphEdge> nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
        onEdgeClick={(_event, edge) => edge.data?.onSelect()}
        fitView fitViewOptions={{ padding: 0.18, maxZoom: 1.08 }}
        nodesDraggable={false} nodesConnectable={false} nodesFocusable={false}
        edgesFocusable={false} elementsSelectable={false} panOnDrag={false}
        zoomOnDoubleClick={false} zoomOnPinch={false} zoomOnScroll={false} preventScrolling={false}
        proOptions={{ hideAttribution: true }} />
    </div>
  </ProviderPreviews.Provider>
}
