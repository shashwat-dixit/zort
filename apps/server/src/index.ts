import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Server } from '@hocuspocus/server'
import { roomIdPattern, seedBoard } from '@zort/board'
import type { BoardTemplate } from '@zort/board'
import * as Y from 'yjs'

const databasePath = resolve(process.env.ZORT_DB_PATH || resolve(import.meta.dirname, '../../../.zort/prototype.sqlite'))
mkdirSync(dirname(databasePath), { recursive: true })
const db = new DatabaseSync(databasePath)
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    snapshot BLOB NOT NULL
  );
`)

const insertRoom = db.prepare('INSERT OR IGNORE INTO rooms (id, snapshot) VALUES (?, ?)')
const selectRoom = db.prepare('SELECT 1 FROM rooms WHERE id = ?')
const readSnapshot = db.prepare('SELECT snapshot FROM rooms WHERE id = ?')
const storeSnapshot = db.prepare('UPDATE rooms SET snapshot = ? WHERE id = ?')

function createRoom(id: string, template: BoardTemplate) {
  const doc = new Y.Doc()
  try {
    seedBoard(doc, template)
    insertRoom.run(id, Y.encodeStateAsUpdate(doc))
  } finally {
    doc.destroy()
  }
}

function send(response: ServerResponse, status: number, body: Record<string, unknown>): never {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(body))
  // Hocuspocus uses a falsy rejection to skip its default HTTP response.
  throw null
}

createRoom('demo', 'notifications')

const localOrigins = new Set(['http://127.0.0.1:5173', 'http://localhost:5173', 'http://127.0.0.1:4173', 'http://localhost:4173'])
const server = new Server({
  name: 'Zort local prototype',
  address: '127.0.0.1',
  port: 1234,
  quiet: true,
  debounce: 1000,
  maxDebounce: 3000,
  websocketOptions: { maxPayload: 1024 * 1024 },

  async onUpgrade({ request, socket }) {
    if (request.url === '/sync' && localOrigins.has(request.headers.origin ?? '')) return
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    throw null
  },

  async onAuthenticate({ documentName }) {
    if (!roomIdPattern.test(documentName) || !selectRoom.get(documentName)) throw new Error('Room unavailable')
  },

  async onLoadDocument({ document, documentName }) {
    const row = readSnapshot.get(documentName)
    if (row?.snapshot instanceof Uint8Array) Y.applyUpdate(document, row.snapshot)
  },

  async onStoreDocument({ document, documentName }) {
    storeSnapshot.run(Y.encodeStateAsUpdate(document), documentName)
  },

  async onRequest({ request, response }) {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1:1234')
    if (request.method === 'GET' && url.pathname === '/api/health') send(response, 200, { status: 'ok' })
    if (request.method === 'POST' && url.pathname === '/api/rooms') {
      if (!localOrigins.has(request.headers.origin ?? '')) send(response, 403, { error: 'Open the local Zort app to create a board.' })
      const template = url.searchParams.get('template') ?? 'blank'
      if (template !== 'blank' && template !== 'notifications') send(response, 400, { error: 'Unknown board template.' })
      const roomId = randomUUID()
      try {
        createRoom(roomId, template)
      } catch (error) {
        console.error('Could not create room', error)
        send(response, 503, { error: 'Could not create a board. Try again.' })
      }
      send(response, 201, { roomId })
    }
    const roomId = url.pathname.match(/^\/api\/rooms\/([\w-]{1,48})$/)?.[1]
    if (request.method === 'GET' && roomId && selectRoom.get(roomId)) send(response, 200, { roomId })
    send(response, 404, { error: 'Board unavailable.' })
  },
})

await server.listen()
console.log('Zort sync is listening on http://127.0.0.1:1234')
