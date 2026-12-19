import * as Y from 'yjs'

export type Point = { x: number; y: number }
export type BoardNode = { id: string; kind: string; label: string; position: Point }
export type BoardEdge = {
  id: string
  source: string
  target: string
  label: string
  sourceHandle?: 'right' | 'bottom'
  targetHandle?: 'left' | 'top'
}
export type BoardTemplate = 'blank' | 'notifications'

export const kindLabels = {
  client: 'Client',
  service: 'Service',
  database: 'Database',
  queue: 'Queue',
  cache: 'Cache',
  note: 'Note',
  cdn: 'CDN',
  'load-balancer': 'Load balancer',
  'api-gateway': 'API gateway',
  worker: 'Worker',
  'external-service': 'External service',
  'object-storage': 'Object storage',
  'event-bus': 'Event bus',
  dns: 'DNS',
  'reverse-proxy': 'Reverse proxy',
  firewall: 'Firewall',
  'service-mesh': 'Service mesh',
  'serverless-function': 'Serverless function',
  scheduler: 'Scheduler',
  'stream-processor': 'Stream processor',
  'search-index': 'Search index',
  'data-warehouse': 'Data warehouse',
  'change-data-capture': 'Change data capture',
  'distributed-log': 'Distributed log',
  'metrics-collector': 'Metrics collector',
  'secrets-manager': 'Secrets manager',
} as const

export type NodeKind = keyof typeof kindLabels

export const roomIdPattern = /^[a-zA-Z0-9_-]{1,48}$/

function record(fields: Record<string, unknown>) {
  return new Y.Map(Object.entries(fields))
}

export class Board {
  readonly nodes: Y.Map<Y.Map<unknown>>
  readonly edges: Y.Map<Y.Map<unknown>>
  readonly meta: Y.Map<string>
  readonly origin = {}
  readonly undo: Y.UndoManager

  constructor(readonly doc: Y.Doc) {
    this.nodes = doc.getMap('nodes')
    this.edges = doc.getMap('edges')
    this.meta = doc.getMap('meta')
    this.undo = new Y.UndoManager([this.nodes, this.edges, this.meta], {
      trackedOrigins: new Set([this.origin]),
      captureTimeout: 0,
    })
  }

  read() {
    const nodes: BoardNode[] = []
    const edges: BoardEdge[] = []
    for (const [id, node] of this.nodes) {
      const kind = node.get('kind')
      const position = node.get('position') as Point
      if (typeof kind !== 'string' || !kind.trim() || !Number.isFinite(position?.x) || !Number.isFinite(position?.y)) continue
      nodes.push({ id, kind, position, label: String(node.get('label') ?? '') })
    }
    const visibleIds = new Set(nodes.map(({ id }) => id))
    for (const [id, edge] of this.edges) {
      const source = String(edge.get('source'))
      const target = String(edge.get('target'))
      if (visibleIds.has(source) && visibleIds.has(target)) {
        const sourceHandle = edge.get('sourceHandle')
        const targetHandle = edge.get('targetHandle')
        edges.push({
          id, source, target, label: String(edge.get('label') ?? ''),
          sourceHandle: sourceHandle === 'right' || sourceHandle === 'bottom' ? sourceHandle : undefined,
          targetHandle: targetHandle === 'left' || targetHandle === 'top' ? targetHandle : undefined,
        })
      }
    }
    return {
      nodes,
      edges,
      title: this.meta.get('title') || 'Untitled board',
      prompt: this.meta.get('prompt') || '',
    }
  }

  addNode(kind: NodeKind, position: Point) {
    const id = crypto.randomUUID()
    this.doc.transact(() => {
      this.nodes.set(id, record({ kind, position, label: kindLabels[kind] }))
    }, this.origin)
    return id
  }

  moveNodes(positions: { id: string; position: Point }[]) {
    this.doc.transact(() => {
      for (const { id, position } of positions) {
        const node = this.nodes.get(id)
        const previous = node?.get('position') as Point | undefined
        if (previous && (previous.x !== position.x || previous.y !== position.y)) node?.set('position', position)
      }
    }, this.origin)
  }

  connect(source: string, target: string, sourceHandle?: string | null, targetHandle?: string | null) {
    if (!this.nodes.has(source) || !this.nodes.has(target)) return
    const id = crypto.randomUUID()
    this.doc.transact(() => {
      this.edges.set(id, record({ source, target, sourceHandle, targetHandle, label: '' }))
    }, this.origin)
    return id
  }

  rename(type: 'node' | 'edge', id: string, label: string) {
    const entry = (type === 'node' ? this.nodes : this.edges).get(id)
    const nextLabel = label.trim()
    if (entry && entry.get('label') !== nextLabel) {
      this.doc.transact(() => entry.set('label', nextLabel), this.origin)
    }
  }

  setMeta(key: 'title' | 'prompt', value: string) {
    const nextValue = value.trim()
    if (this.meta.get(key) !== nextValue) {
      this.doc.transact(() => this.meta.set(key, nextValue), this.origin)
    }
  }

  remove(nodeIds: string[], edgeIds: string[]) {
    const removedNodes = new Set(nodeIds)
    const removedEdges = new Set(edgeIds)
    this.doc.transact(() => {
      for (const [id, edge] of this.edges) {
        if (removedNodes.has(String(edge.get('source'))) || removedNodes.has(String(edge.get('target')))) {
          removedEdges.add(id)
        }
      }
      for (const id of removedEdges) this.edges.delete(id)
      for (const id of removedNodes) this.nodes.delete(id)
    }, this.origin)
  }
}

export function seedBoard(doc: Y.Doc, template: BoardTemplate) {
  const nodes = doc.getMap<Y.Map<unknown>>('nodes')
  const edges = doc.getMap<Y.Map<unknown>>('edges')
  const meta = doc.getMap<string>('meta')
  doc.transact(() => {
    if (template === 'blank') {
      meta.set('title', 'Untitled board')
      return
    }
    meta.set('title', 'Design a notification service')
    meta.set('prompt', 'Design a service that sends email and push notifications. Walk through the request, then decide how to retry timed-out deliveries without sending the same notification twice.')
    const items: BoardNode[] = [
      { id: 'client', kind: 'client', label: 'Client', position: { x: 0, y: 45 } },
      { id: 'api', kind: 'service', label: 'Notification API', position: { x: 255, y: 45 } },
      { id: 'queue', kind: 'queue', label: 'Job queue', position: { x: 535, y: 45 } },
      { id: 'worker', kind: 'service', label: 'Delivery worker', position: { x: 255, y: 220 } },
      { id: 'providers', kind: 'service', label: 'Email / push', position: { x: 535, y: 220 } },
      { id: 'log', kind: 'database', label: 'Delivery log', position: { x: 255, y: 394 } },
      { id: 'note', kind: 'note', label: 'What happens if a provider times out?', position: { x: 535, y: 394 } },
    ]
    for (const { id, ...fields } of items) nodes.set(id, record(fields))
    const links = [
      { source: 'client', target: 'api', label: 'POST /send' },
      { source: 'api', target: 'queue', label: 'Enqueue' },
      { source: 'queue', target: 'worker', label: 'Consume' },
      { source: 'worker', target: 'providers', label: 'Deliver' },
      { source: 'worker', target: 'log', label: 'Record status' },
    ]
    for (const [index, link] of links.entries()) edges.set(`example-${index}`, record(link))
  })
}
