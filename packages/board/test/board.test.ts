import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as Y from 'yjs'
import { Board } from '../src/index'

function sync(source: Board, target: Board) {
  const update = Y.encodeStateAsUpdate(source.doc, Y.encodeStateVector(target.doc))
  Y.applyUpdate(target.doc, update)
}

test('concurrent moves and renames merge, and local undo preserves the remote rename', () => {
  const a = new Board(new Y.Doc())
  const b = new Board(new Y.Doc())
  try {
    const id = a.addNode('service', { x: 0, y: 0 })
    sync(a, b)
    a.moveNodes([{ id, position: { x: 50, y: 70 } }])
    b.rename('node', id, 'Order API')
    sync(a, b)
    sync(b, a)
    assert.deepEqual(a.read().nodes, b.read().nodes)
    assert.equal(a.read().nodes[0].label, 'Order API')
    assert.deepEqual(a.read().nodes[0].position, { x: 50, y: 70 })

    a.undo.undo()
    sync(a, b)
    assert.deepEqual(b.read().nodes[0].position, { x: 0, y: 0 })
    assert.equal(b.read().nodes[0].label, 'Order API')
  } finally {
    a.doc.destroy()
    b.doc.destroy()
  }
})

test('concurrent node deletion hides an edge to the deleted node after replay', () => {
  const a = new Board(new Y.Doc())
  const b = new Board(new Y.Doc())
  try {
    const source = a.addNode('client', { x: 0, y: 0 })
    const target = a.addNode('service', { x: 200, y: 0 })
    sync(a, b)
    a.remove([source], [])
    b.connect(source, target)
    sync(b, a)
    sync(a, b)
    sync(b, a)
    assert.equal(a.read().nodes.length, 1)
    assert.deepEqual(a.read().edges, [])
    assert.deepEqual(a.read(), b.read())
  } finally {
    a.doc.destroy()
    b.doc.destroy()
  }
})

test('a snapshot keeps original, specialized, and future component types and their connections', () => {
  const source = new Board(new Y.Doc())
  const restored = new Board(new Y.Doc())
  try {
    const client = source.addNode('client', { x: 0, y: 0 })
    const mesh = source.addNode('service-mesh', { x: 200, y: 0 })
    const future = source.addNode('database', { x: 400, y: 0 })
    source.nodes.get(future)?.set('kind', 'future-storage')
    source.rename('node', future, 'Custom storage')
    const firstEdge = source.connect(client, mesh, 'right', 'left')
    const secondEdge = source.connect(mesh, future, 'right', 'left')

    Y.applyUpdate(restored.doc, Y.encodeStateAsUpdate(source.doc))
    const { nodes, edges } = restored.read()
    assert.deepEqual(nodes.map(({ id, kind, label }) => [id, kind, label]), [
      [client, 'client', 'Client'],
      [mesh, 'service-mesh', 'Service mesh'],
      [future, 'future-storage', 'Custom storage'],
    ])
    assert.deepEqual(edges.map(({ id, source, target }) => [id, source, target]), [
      [firstEdge, client, mesh],
      [secondEdge, mesh, future],
    ])
  } finally {
    source.doc.destroy()
    restored.doc.destroy()
  }
})

test('the board hides a stored component with an invalid position and its connection', () => {
  const board = new Board(new Y.Doc())
  try {
    const source = board.addNode('api-gateway', { x: 0, y: 0 })
    const target = board.addNode('event-bus', { x: 200, y: 0 })
    board.connect(source, target)
    board.nodes.get(target)?.set('position', { x: Infinity, y: 0 })

    assert.deepEqual(board.read().nodes.map(({ id }) => id), [source])
    assert.deepEqual(board.read().edges, [])
  } finally {
    board.doc.destroy()
  }
})
