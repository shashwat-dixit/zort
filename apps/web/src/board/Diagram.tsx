import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Background, BackgroundVariant, Handle, MarkerType, MiniMap, Position, ReactFlow,
  ViewportPortal, useNodesInitialized, useReactFlow,
} from '@xyflow/react'
import type { Connection, Edge, EdgeChange, Node, NodeChange, NodeProps } from '@xyflow/react'
import {
  Cloud, Database, Layers3, Maximize, Minus, Monitor, Plus, Server, StickyNote,
} from 'lucide-react'
import { kindLabels } from '@zort/board'
import type { Board, NodeKind, Point } from '@zort/board'
import type { Participant } from './useRoom'

export const nodeIcons = {
  client: Monitor,
  service: Server,
  database: Database,
  queue: Layers3,
  cache: Cloud,
  note: StickyNote,
}

type CanvasNode = Node<{ kind: NodeKind; label: string }, 'component'>
type Selection = { nodes: string[]; edges: string[] }

const markerEnd = { type: MarkerType.ArrowClosed, width: 16, height: 16, color: '#73847e' }
const edgeOptions = {
  type: 'smoothstep',
  markerEnd,
  style: { stroke: '#73847e', strokeWidth: 1.4 },
  labelBgStyle: { fill: '#f3f5f1' },
  labelStyle: { fill: '#53675d', fontWeight: 600, fontSize: 10 },
  labelBgPadding: [6, 4] as [number, number],
  labelBgBorderRadius: 4,
}

function ComponentNode({ data, selected }: NodeProps<CanvasNode>) {
  const Icon = nodeIcons[data.kind]
  return (
    <div className={`diagram-node tone-${data.kind}${selected ? ' is-selected' : ''}`}>
      <Handle type="target" id="left" position={Position.Left} />
      <Handle type="target" id="top" position={Position.Top} />
      <span className="node-icon"><Icon size={18} strokeWidth={1.85} /></span>
      <div className="node-text">
        <span>{kindLabels[data.kind]}</span>
        <strong>{data.label || kindLabels[data.kind]}</strong>
      </div>
      <Handle type="source" id="right" position={Position.Right} />
      <Handle type="source" id="bottom" position={Position.Bottom} />
    </div>
  )
}

const nodeTypes = { component: ComponentNode }

function changedSelection(current: string[], changes: (NodeChange<CanvasNode> | EdgeChange)[]) {
  const next = new Set(current)
  for (const change of changes) {
    if (change.type === 'select') {
      if (change.selected) next.add(change.id)
      else next.delete(change.id)
    }
  }
  return [...next]
}

interface DiagramProps {
  board: Board
  diagram: ReturnType<Board['read']>
  selection: Selection
  setSelection: React.Dispatch<React.SetStateAction<Selection>>
  participants: Participant[]
  sendCursor: (point: Point | null) => void
}

export function Diagram({ board, diagram, selection, setSelection, participants, sendCursor }: DiagramProps) {
  const flow = useReactFlow<CanvasNode, Edge>()
  const [positions, setPositions] = useState<Record<string, Point>>({})
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({})
  const nodesInitialized = useNodesInitialized()
  const [zoom, setZoom] = useState(1)
  const lastCursorAt = useRef(0)
  const fittedInitially = useRef(false)

  const nodes: CanvasNode[] = diagram.nodes.map((node) => ({
    id: node.id,
    type: 'component',
    position: positions[node.id] ?? node.position,
    measured: sizes[node.id],
    selected: selection.nodes.includes(node.id),
    data: { kind: node.kind, label: node.label },
    ariaLabel: node.label,
  }))
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const edges: Edge[] = diagram.edges.map((edge) => {
    const source = byId.get(edge.source)!
    const target = byId.get(edge.target)!
    const vertical = target.position.y > source.position.y + 95
      && Math.abs(target.position.x - source.position.x) < (target.position.y - source.position.y) * 1.75
    return {
      ...edge,
      sourceHandle: edge.sourceHandle ?? (vertical ? 'bottom' : 'right'),
      targetHandle: edge.targetHandle ?? (vertical ? 'top' : 'left'),
      selected: selection.edges.includes(edge.id),
      ariaLabel: edge.label || `Connection from ${source.data.label} to ${target.data.label}`,
    }
  })

  useEffect(() => {
    if (fittedInitially.current || !nodesInitialized) return
    fittedInitially.current = true
    void flow.fitView({ maxZoom: 1.05, padding: 0.14 }).then(() => setZoom(flow.getZoom()))
  }, [flow, nodesInitialized])

  const onNodesChange = useCallback((changes: NodeChange<CanvasNode>[]) => {
    const dimensions = changes.filter((change) => change.type === 'dimensions')
    if (dimensions.length) {
      setSizes((current) => {
        const next = { ...current }
        for (const change of dimensions) {
          if (change.dimensions) next[change.id] = change.dimensions
        }
        return next
      })
    }
    const moves = changes.filter((change) => change.type === 'position')
    const keyboardMoves: { id: string; position: Point }[] = []
    if (moves.length) {
      setPositions((current) => {
        const next = { ...current }
        for (const change of moves) {
          if (change.position && change.dragging !== undefined) next[change.id] = change.position
        }
        return next
      })
      for (const change of moves) {
        if (change.position && change.dragging === undefined) keyboardMoves.push({ id: change.id, position: change.position })
      }
      if (keyboardMoves.length) board.moveNodes(keyboardMoves)
    }
    if (changes.some((change) => change.type === 'select')) {
      setSelection((current) => ({ ...current, nodes: changedSelection(current.nodes, changes) }))
    }
  }, [board, setSelection])

  function onConnect({ source, target, sourceHandle, targetHandle }: Connection) {
    const id = board.connect(source, target, sourceHandle, targetHandle)
    if (id) setSelection({ nodes: [], edges: [id] })
  }

  return (
    <section
      className="canvas-stage"
      aria-label="Diagram canvas"
      onPointerLeave={() => sendCursor(null)}
      onPointerMove={(event) => {
        if (performance.now() - lastCursorAt.current < 40) return
        lastCursorAt.current = performance.now()
        sendCursor(flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }))
      }}
    >
      <ReactFlow
        colorMode="light"
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        defaultEdgeOptions={edgeOptions}
        minZoom={0.2}
        maxZoom={2}
        onNodesChange={onNodesChange}
        onEdgesChange={(changes) => {
          if (changes.some((change) => change.type === 'select')) {
            setSelection((current) => ({ ...current, edges: changedSelection(current.edges, changes) }))
          }
        }}
        onNodeDragStop={(_, node, dragged) => {
          const moved = dragged.length ? dragged : [node]
          board.moveNodes(moved.map(({ id, position }) => ({ id, position })))
          setPositions((current) => {
            const next = { ...current }
            for (const item of moved) delete next[item.id]
            return next
          })
        }}
        onConnect={onConnect}
        onDelete={({ nodes, edges }) => {
          board.remove(nodes.map(({ id }) => id), edges.map(({ id }) => id))
          setSelection({ nodes: [], edges: [] })
        }}
        onMove={(_, view) => setZoom(view.zoom)}
        deleteKeyCode={['Backspace', 'Delete']}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.1} color="#cdd6cf" />
        <MiniMap pannable zoomable style={{ width: 132, height: 91 }} nodeColor="#8caa99" maskColor="#f4f7f2af" ariaLabel="Board overview" />
        <ViewportPortal>
          {participants.map((peer) => peer.cursor && (
            <span className="peer-cursor" key={peer.id} style={{ left: peer.cursor.x, top: peer.cursor.y, color: peer.color }}>
              <span className="cursor-tip" /><span className="cursor-name" style={{ backgroundColor: peer.color }}>{peer.name}</span>
            </span>
          ))}
        </ViewportPortal>
      </ReactFlow>
      {!nodes.length && (
        <div className="empty-board">
          <Layers3 size={27} aria-hidden />
          <strong>Start with a component</strong>
          <span>Choose a client, service, or data store from the palette.</span>
        </div>
      )}
      <div className="viewport-controls" aria-label="Zoom controls">
        <button aria-label="Zoom out" title="Zoom out" onClick={() => void flow.zoomOut({ duration: 180 })}><Minus size={16} /></button>
        <span>{Math.round(zoom * 100)}%</span>
        <button aria-label="Zoom in" title="Zoom in" onClick={() => void flow.zoomIn({ duration: 180 })}><Plus size={16} /></button>
        <button aria-label="Fit diagram" title="Fit diagram" onClick={() => void flow.fitView({ maxZoom: 1.05, padding: 0.14, duration: 240 })}><Maximize size={15} /></button>
      </div>
      <span className="board-count">{diagram.nodes.length} {diagram.nodes.length === 1 ? 'component' : 'components'} · {diagram.edges.length} {diagram.edges.length === 1 ? 'connection' : 'connections'}</span>
    </section>
  )
}
