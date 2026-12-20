import { useEffect, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import { BaseEdge, getSmoothStepPath, useReactFlow } from '@xyflow/react'
import type { Edge, EdgeProps } from '@xyflow/react'
import type { Point } from '@zort/board'

type Side = 'source' | 'target'
type Drop = { node: string; handle: string } | 'empty'
type PointerStart = { id: number; point: Point }
type Drag = PointerStart & { side: Side; grip: SVGCircleElement; moved: boolean }
export type CanvasEdge = Edge<{
  tap: (point: Point, type: string) => void
  drop: (side: Side, drop: Drop) => void
}, 'connector'>

const dragThreshold = 7

function screenPoint(event: PointerEvent) {
  return { x: event.clientX, y: event.clientY }
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function dropAt(grip: SVGCircleElement, point: Point, side: Side): Drop | undefined {
  const hit = document.elementFromPoint(point.x, point.y)
  if (!hit || hit.closest('.canvas-stage') !== grip.closest('.canvas-stage')) return
  const handle = hit.closest<HTMLElement>('.react-flow__handle')
  if (handle) {
    const { nodeid: node, handleid } = handle.dataset
    if (node && handleid && handle.classList.contains(side)) return { node, handle: handleid }
    return
  }
  if (hit.matches('.react-flow__pane, .react-flow__background')) return 'empty'
}

export function ConnectorEdge(props: EdgeProps<CanvasEdge>) {
  const { id, selected, data, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition } = props
  const flow = useReactFlow()
  const drag = useRef<Drag | null>(null)
  const tapStart = useRef<PointerStart | null>(null)
  const [preview, setPreview] = useState<{ fixed: Point; end: Point } | null>(null)
  const [path, labelX, labelY] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition })

  function clearDrag() {
    const active = drag.current
    if (!active) return
    drag.current = null
    if (active.grip.hasPointerCapture(active.id)) active.grip.releasePointerCapture(active.id)
    setPreview(null)
  }

  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') clearDrag()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [])

  useEffect(() => {
    if (!selected) clearDrag()
  }, [selected])

  function beginDrag(event: PointerEvent<SVGCircleElement>, side: Side) {
    if (!event.isPrimary || event.button !== 0) return
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, point: screenPoint(event), side, grip: event.currentTarget, moved: false }
    tapStart.current = null
  }

  function moveDrag(event: PointerEvent<SVGCircleElement>) {
    const active = drag.current
    if (active?.id !== event.pointerId) return
    const point = screenPoint(event)
    if (!active.moved && distance(active.point, point) < dragThreshold) return
    active.moved = true
    const fixed = active.side === 'source' ? { x: targetX, y: targetY } : { x: sourceX, y: sourceY }
    setPreview({ fixed, end: flow.screenToFlowPosition(point) })
  }

  function endDrag(event: PointerEvent<SVGCircleElement>) {
    const active = drag.current
    if (active?.id !== event.pointerId) return
    const point = screenPoint(event)
    const drop = active.moved || distance(active.point, point) >= dragThreshold
      ? dropAt(active.grip, point, active.side)
      : undefined
    clearDrag()
    if (drop) data?.drop(active.side, drop)
  }

  function endTap(event: PointerEvent<SVGGElement>) {
    const start = tapStart.current
    tapStart.current = null
    const point = screenPoint(event)
    if (start?.id !== event.pointerId || distance(start.point, point) >= dragThreshold) return
    data?.tap(point, event.pointerType)
  }

  return <>
    <g
      className="connector-body nopan"
      onPointerDown={(event) => {
        if (event.isPrimary && event.button === 0) tapStart.current = { id: event.pointerId, point: screenPoint(event) }
      }}
      onPointerUp={endTap}
      onPointerCancel={() => { tapStart.current = null }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <BaseEdge
        id={id}
        path={path}
        label={props.label}
        labelX={labelX}
        labelY={labelY}
        labelStyle={props.labelStyle}
        labelBgStyle={props.labelBgStyle}
        labelBgPadding={props.labelBgPadding}
        labelBgBorderRadius={props.labelBgBorderRadius}
        style={props.style}
        markerStart={props.markerStart}
        markerEnd={props.markerEnd}
        interactionWidth={props.interactionWidth}
      />
    </g>
    {preview && <line className="connector-preview" x1={preview.fixed.x} y1={preview.fixed.y} x2={preview.end.x} y2={preview.end.y} />}
    {selected && (['source', 'target'] as const).map((side) => {
      const source = side === 'source'
      const position = source ? sourcePosition : targetPosition
      const offset = 11
      const x = (source ? sourceX : targetX) + (position === 'left' ? -offset : position === 'right' ? offset : 0)
      const y = (source ? sourceY : targetY) + (position === 'top' ? -offset : position === 'bottom' ? offset : 0)
      return <circle
        key={side}
        className="connector-grip nopan"
        data-side={side}
        cx={x}
        cy={y}
        r={8}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => beginDrag(event, side)}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={clearDrag}
        onLostPointerCapture={clearDrag}
      />
    })}
  </>
}
