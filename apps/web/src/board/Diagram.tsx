import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Background, BackgroundVariant, Handle, MarkerType, MiniMap, Panel, Position, ReactFlow,
  ViewportPortal, useNodesInitialized, useReactFlow,
} from '@xyflow/react'
import type { Connection, EdgeChange, Node, NodeChange, NodeProps } from '@xyflow/react'
import { Layers3, Maximize, Minus, Plus, Redo2, Undo2 } from 'lucide-react'
import type { Board, Point } from '@zort/board'
import type { Participant } from './useRoom'
import { ComponentIcon } from './ComponentIcon'
import { componentFor } from './components'
import { ConnectorEdge } from './ConnectorEdge'
import type { CanvasEdge } from './ConnectorEdge'
import type { Grid } from './display'

type CanvasNode = Node<{ kind: string; label: string }, 'component'>
type Selection = { nodes: string[]; edges: string[] }

const marker = { type: MarkerType.ArrowClosed, width: 16, height: 16, color: 'var(--edge)' }
const edgeOptions = {
  type: 'connector',
  markerEnd: marker,
  interactionWidth: 30,
  style: { stroke: 'var(--edge)', strokeWidth: 1.4 },
  labelBgStyle: { fill: 'var(--canvas)' },
  labelStyle: { fill: 'var(--muted)', fontWeight: 600, fontSize: 10 },
  labelBgPadding: [6, 4] as [number, number],
  labelBgBorderRadius: 4,
}

function ComponentNode({ data, selected }: NodeProps<CanvasNode>) {
  const { label, displayLabel, tone } = componentFor(data.kind)
  const customLabel = data.label && data.label !== label
  return (
    <div className={`diagram-node tone-${tone}${selected ? ' is-selected' : ''}`}>
      <Handle type="target" id="left" position={Position.Left} />
      <Handle type="target" id="top" position={Position.Top} />
      <ComponentIcon kind={data.kind} className="node-icon" size={18} />
      <div className="node-text">
        {customLabel && <span>{displayLabel}</span>}
        <strong>{customLabel ? data.label : displayLabel}</strong>
      </div>
      <Handle type="source" id="right" position={Position.Right} />
      <Handle type="source" id="bottom" position={Position.Bottom} />
    </div>
  )
}

const nodeTypes = { component: ComponentNode }
const edgeTypes = { connector: ConnectorEdge }
const proOptions = { hideAttribution: true }
const gridlines = {
  broad: { gap: 44, lineWidth: 1.2, color: 'var(--grid-broad)' },
  thin: { gap: 20, lineWidth: 0.65, color: 'var(--grid-thin)' },
}

export function BoardCounts({ diagram }: { diagram: ReturnType<Board['read']> }) {
  const { nodes, edges } = diagram
  return <div className="board-count" aria-label="Board totals">
    <span>{nodes.length} {nodes.length === 1 ? 'component' : 'components'}</span>
    <span>{edges.length} {edges.length === 1 ? 'connection' : 'connections'}</span>
  </div>
}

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
  grid: Grid
  colorMode: 'light' | 'dark'
  readOnly?: boolean
}

export function Diagram({ board, diagram, selection, setSelection, participants, sendCursor, grid, colorMode, readOnly = false }: DiagramProps) {
  const flow = useReactFlow<CanvasNode, CanvasEdge>()
  const [positions, setPositions] = useState<Record<string, Point>>({})
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({})
  const nodesInitialized = useNodesInitialized()
  const [zoom, setZoom] = useState(1)
  const lastCursorAt = useRef(0)
  const lastTap = useRef<{ edge: string; point: Point; type: string; at: number } | null>(null)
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
  const edges: CanvasEdge[] = diagram.edges.map((edge) => {
    const source = byId.get(edge.source)!
    const target = byId.get(edge.target)!
    const vertical = target.position.y > source.position.y + 95
      && Math.abs(target.position.x - source.position.x) < (target.position.y - source.position.y) * 1.75
    const sourceHandle = edge.sourceHandle ?? (vertical ? 'bottom' : 'right')
    const targetHandle = edge.targetHandle ?? (vertical ? 'top' : 'left')
    const direction = edge.direction === 'two-way' ? 'Two-way' : 'One-way'
    return {
      ...edge,
      type: 'connector',
      sourceHandle,
      targetHandle,
      selected: selection.edges.includes(edge.id),
      markerStart: edge.direction === 'two-way' ? marker : undefined,
      ariaLabel: `${direction} connection from ${source.data.label} to ${target.data.label}.${edge.label ? ` ${edge.label}.` : ''} Press D to change direction.`,
      data: {
        tap: (point, type) => {
          const at = performance.now()
          const previous = lastTap.current
          if (previous?.edge === edge.id && previous.type === type && at - previous.at < 350
            && Math.hypot(previous.point.x - point.x, previous.point.y - point.y) < 24) {
            lastTap.current = null
            board.toggleEdgeDirection(edge.id)
          } else {
            lastTap.current = { edge: edge.id, point, type, at }
          }
        },
        drop: (side, drop) => {
          if (drop === 'empty') {
            board.remove([], [edge.id])
            setSelection((current) => ({ ...current, edges: current.edges.filter((id) => id !== edge.id) }))
          } else {
            const current = side === 'source' ? { node: edge.source, handle: sourceHandle } : { node: edge.target, handle: targetHandle }
            if (drop.node !== current.node || drop.handle !== current.handle) {
              board.reconnect(edge.id, side, drop.node, drop.handle, side === 'source' ? targetHandle : sourceHandle)
            }
          }
        },
      },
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
      onPointerDownCapture={(event) => {
        const target = event.target as Element
        const edge = target.closest('.connector-body')?.closest('.react-flow__edge')?.getAttribute('data-id')
        if (edge !== lastTap.current?.edge) lastTap.current = null
      }}
      onPointerCancelCapture={() => { lastTap.current = null }}
      onKeyDown={(event) => {
        if (event.key.toLowerCase() !== 'd' || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return
        const id = (event.target as Element).closest('.react-flow__edge')?.getAttribute('data-id')
        if (id) {
          event.preventDefault()
          board.toggleEdgeDirection(id)
        }
      }}
      onPointerMove={(event) => {
        if (performance.now() - lastCursorAt.current < 40) return
        lastCursorAt.current = performance.now()
        sendCursor(flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }))
      }}
    >
      <ReactFlow
        colorMode={colorMode}
        proOptions={proOptions}
        edgesReconnectable={false}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        edgesFocusable={!readOnly}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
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
        onEdgeClick={(event, edge) => {
          if (!event.shiftKey && !event.metaKey && !event.ctrlKey) {
            setSelection({ nodes: [], edges: [edge.id] })
          }
        }}
        onDelete={({ nodes, edges }) => {
          board.remove(nodes.map(({ id }) => id), edges.map(({ id }) => id))
          setSelection({ nodes: [], edges: [] })
        }}
        onMove={(_, view) => setZoom(view.zoom)}
        deleteKeyCode={readOnly ? null : ['Backspace', 'Delete']}
      >
        {grid !== 'off' && <Background variant={BackgroundVariant.Lines} {...gridlines[grid]} />}
        <Panel position="bottom-right" className="board-overview">
          <MiniMap pannable zoomable style={{ width: 132, height: 91 }} nodeColor="var(--minimap-node)" maskColor="var(--minimap-mask)" ariaLabel="Board overview" />
          <BoardCounts diagram={diagram} />
        </Panel>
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
      <div className="canvas-controls">
        <div className="floating-controls" role="group" aria-label="History controls">
          <button aria-label="Undo" title="Undo" disabled={readOnly || !board.undo.canUndo()} onClick={() => board.undo.undo()}><Undo2 size={17} /></button>
          <button aria-label="Redo" title="Redo" disabled={readOnly || !board.undo.canRedo()} onClick={() => board.undo.redo()}><Redo2 size={17} /></button>
        </div>
        <div className="floating-controls" role="group" aria-label="Zoom controls">
          <button aria-label="Zoom out" title="Zoom out" onClick={() => void flow.zoomOut({ duration: 180 })}><Minus size={16} /></button>
          <span>{Math.round(zoom * 100)}%</span>
          <button aria-label="Zoom in" title="Zoom in" onClick={() => void flow.zoomIn({ duration: 180 })}><Plus size={16} /></button>
          <button aria-label="Fit diagram" title="Fit diagram" onClick={() => void flow.fitView({ maxZoom: 1.05, padding: 0.14, duration: 240 })}><Maximize size={15} /></button>
        </div>
      </div>
    </section>
  )
}
