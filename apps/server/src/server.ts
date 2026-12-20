import { mkdirSync, readFileSync, statfsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Server } from '@hocuspocus/server'
import { Board, roomIdPattern, seedBoard } from '@zort/board'
import type { BoardTemplate } from '@zort/board'
import * as Y from 'yjs'
import type { Auth } from './auth'
import { createStaticHandler, securityHeaders } from './static'

export type ConnectionUser = { id: string; email: string | null }
export type ConnectionContext = { user: ConnectionUser | null }

// Pilot guards (hosted pilot D7). Tests pass smaller values.
export type Limits = {
  roomBytes: number // a stored room above this goes read-only
  heapBytes: number // above this, rooms that are not loaded yet wait
  minFreeBytes: number // below this free space on the data volume, nothing grows
  roomsPerDay: number // rooms one user may create in 24 hours
  connectionsPerRoom: number
}
export const defaultLimits: Limits = {
  roomBytes: 1024 * 1024,
  heapBytes: 180 * 1024 * 1024,
  minFreeBytes: 300 * 1024 * 1024,
  roomsPerDay: 30,
  connectionsPerRoom: 12,
}

type Options = {
  dbPath: string
  port?: number
  host?: string
  // null when VITE_OIDC_ISSUER / VITE_OIDC_CLIENT_ID are not set: guests only, no new server boards.
  auth: Auth | null
  origins?: Set<string>
  // Production: the built web app to serve, and the extra connect-src entries for its CSP.
  staticDir?: string
  connectSources?: string[]
  version?: string
  limits?: Partial<Limits>
  freeBytes?: () => number
}

// A local board moves to the server as one Yjs update. Same limit as a WebSocket message.
export const maxBoardBytes = 1024 * 1024
export const localOrigins = new Set(['http://127.0.0.1:5173', 'http://localhost:5173', 'http://127.0.0.1:4173', 'http://localhost:4173'])

class HttpError {
  constructor(readonly status: number, readonly message: string) {}
}

function openDatabase(path: string) {
  mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      snapshot BLOB NOT NULL
    );
  `)
  const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number }
  if (version < 1) {
    // Zort keys its data on users.id. The Cognito subject is only a lookup column, because
    // it changes when the apps switch to ocean-auth.
    db.exec(`
      BEGIN;
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        cognito_sub TEXT NOT NULL UNIQUE,
        email TEXT,
        email_verified INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      ALTER TABLE rooms ADD COLUMN owner_id TEXT REFERENCES users(id);
      PRAGMA user_version = 1;
      COMMIT;
    `)
  }
  if (version < 2) {
    // SQLite refuses a non-constant default on ADD COLUMN, so createRoom() sets created_at.
    db.exec(`
      BEGIN;
      ALTER TABLE rooms ADD COLUMN created_at TEXT;
      ALTER TABLE rooms ADD COLUMN full INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX rooms_owner_created ON rooms (owner_id, created_at);
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      PRAGMA user_version = 2;
      COMMIT;
    `)
  }
  return db
}

function readBody(request: IncomingMessage) {
  return new Promise<Uint8Array>((resolve, reject) => {
    const declared = Number(request.headers['content-length'] ?? 0)
    if (declared > maxBoardBytes) return reject(new HttpError(413, 'This board is too large to share.'))
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > maxBoardBytes) {
        request.destroy()
        reject(new HttpError(413, 'This board is too large to share.'))
      } else {
        chunks.push(chunk)
      }
    })
    request.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))))
    request.on('error', reject)
  })
}

// Apply the uploaded update to a fresh document and check that it is a readable board.
export function normalizeBoardUpdate(update: Uint8Array) {
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, update)
    // An update with missing dependencies leaves pending structs and is not a full board.
    if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error('incomplete update')
    new Board(doc).read()
    return Y.encodeStateAsUpdate(doc)
  } catch {
    throw new HttpError(400, 'This board could not be read.')
  } finally {
    doc.destroy()
  }
}

function send(response: ServerResponse, status: number, body: Record<string, unknown>): never {
  response.writeHead(status, { ...securityHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(body))
  // Hocuspocus uses a falsy rejection to skip its default HTTP response.
  throw null
}

function bearer(request: IncomingMessage) {
  return request.headers.authorization?.match(/^Bearer ([\w.~+/=-]+)$/)?.[1] ?? ''
}

export function createZortServer({
  dbPath, port = 1234, host = '127.0.0.1', auth, origins = localOrigins, staticDir, connectSources = [], version = 'dev',
  limits: limitOverrides, freeBytes,
}: Options) {
  const limits = { ...defaultLimits, ...limitOverrides }
  const db = openDatabase(dbPath)
  const dataDir = dirname(dbPath)
  const insertRoom = db.prepare("INSERT OR IGNORE INTO rooms (id, snapshot, owner_id, created_at) VALUES (?, ?, ?, datetime('now'))")
  const countRecentRooms = db.prepare("SELECT COUNT(*) AS n FROM rooms WHERE owner_id = ? AND created_at > datetime('now', '-1 day')")
  const selectFull = db.prepare('SELECT full FROM rooms WHERE id = ?')
  const markFull = db.prepare('UPDATE rooms SET full = 1 WHERE id = ?')
  const readSetting = db.prepare('SELECT value FROM settings WHERE key = ?')
  const writeSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
  const deleteOldDemos = db.prepare("DELETE FROM rooms WHERE id LIKE 'demo-%' AND id != ? AND created_at < datetime('now', '-2 days')")
  const serveStatic = staticDir ? createStaticHandler({ root: staticDir, connectSources }) : null
  const selectRoom = db.prepare('SELECT 1 FROM rooms WHERE id = ?')
  const readSnapshot = db.prepare('SELECT snapshot FROM rooms WHERE id = ?')
  const storeSnapshot = db.prepare('UPDATE rooms SET snapshot = ? WHERE id = ?')
  const findUser = db.prepare('SELECT id, email FROM users WHERE cognito_sub = ?')
  const saveUser = db.prepare(`
    INSERT INTO users (id, cognito_sub, email, email_verified) VALUES (?, ?, ?, ?)
    ON CONFLICT(cognito_sub) DO UPDATE SET
      email = COALESCE(excluded.email, users.email),
      email_verified = CASE WHEN excluded.email IS NULL THEN users.email_verified ELSE excluded.email_verified END
    RETURNING id, email
  `)

  function createRoom(id: string, snapshot: Uint8Array, ownerId: string | null) {
    insertRoom.run(id, snapshot, ownerId)
  }

  function seeded(template: BoardTemplate) {
    const doc = new Y.Doc()
    try {
      seedBoard(doc, template)
      return Y.encodeStateAsUpdate(doc)
    } finally {
      doc.destroy()
    }
  }

  // Find or create the Zort user for a verified subject. Reads userinfo only for a new
  // user or one with no email yet. A userinfo failure keeps the stored email.
  async function upsertUser(subject: string, token: string): Promise<ConnectionUser> {
    const existing = findUser.get(subject) as ConnectionUser | undefined
    if (existing?.email) return { id: existing.id, email: existing.email }
    const profile = await auth!.fetchProfile(token)
    const saved = saveUser.get(randomUUID(), subject, profile?.email ?? null, profile?.emailVerified ? 1 : 0) as ConnectionUser
    return { id: saved.id, email: saved.email }
  }

  async function requireUser(request: IncomingMessage) {
    if (!auth) throw new HttpError(503, 'Sign-in is not configured.')
    const token = bearer(request)
    if (!token) throw new HttpError(401, 'Sign in to create a board.')
    const result = await auth.verifyAccessToken(token)
    if (!result.ok) {
      throw result.kind === 'invalid'
        ? new HttpError(401, 'Sign in again to create a board.')
        : new HttpError(503, 'Sign-in is unavailable. Try again.')
    }
    try {
      return await upsertUser(result.subject, token)
    } catch (error) {
      console.error('Could not save user', error)
      throw new HttpError(503, 'Sign-in is unavailable. Try again.')
    }
  }

  // The demo gets a new room after each session (hosted pilot D7), so one visitor cannot
  // spoil it for the next, and a cached copy of an old demo cannot merge into the new one.
  function currentDemo() {
    const current = (readSetting.get('demo') as { value: string } | undefined)?.value
    if (current && selectRoom.get(current)) return current
    return nextDemo()
  }
  function nextDemo() {
    const sequence = Number((readSetting.get('demo-seq') as { value: string } | undefined)?.value ?? 0) + 1
    const id = `demo-${sequence}`
    createRoom(id, seeded('notifications'), null)
    writeSetting.run('demo-seq', String(sequence))
    writeSetting.run('demo', id)
    deleteOldDemos.run(id)
    return id
  }
  currentDemo()

  // Free space on the data volume, checked every 60 s. Below the limit, nothing grows.
  const measureFree = freeBytes ?? (() => {
    const stats = statfsSync(dataDir)
    return stats.bavail * stats.bsize
  })
  let diskLow = false
  function checkDisk() {
    try {
      const low = measureFree() < limits.minFreeBytes
      if (low && !diskLow) console.warn('Data volume is low on space: rooms are read-only')
      diskLow = low
      if (low) for (const document of server.hocuspocus.documents.values()) setReadOnly(document, 'disk-full')
    } catch (error) {
      console.error('Could not read free disk space', error)
    }
  }

  type HocuspocusDocument = ReturnType<typeof server.hocuspocus.documents.get> & object
  function setReadOnly(document: HocuspocusDocument, reason: 'board-full' | 'disk-full') {
    for (const connection of document.getConnections()) connection.readOnly = true
    document.broadcastStateless(JSON.stringify({ readOnly: reason }))
  }

  function lastBackup() {
    try {
      return readFileSync(join(dataDir, 'backup-ok'), 'utf8').trim() || null
    } catch {
      return null
    }
  }

  const server = new Server<ConnectionContext>({
    name: 'Zort',
    address: host,
    port,
    quiet: true,
    debounce: 1000,
    maxDebounce: 3000,
    websocketOptions: { maxPayload: maxBoardBytes },

    async onUpgrade({ request, socket }) {
      if (request.url === '/sync' && origins.has(request.headers.origin ?? '')) return
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      throw null
    },

    // Reasons travel to the client as `reason` (Hocuspocus sends `error.reason`).
    async onAuthenticate({ documentName, token, instance, connectionConfig }) {
      if (!roomIdPattern.test(documentName) || !selectRoom.get(documentName)) throw { reason: 'room-unavailable' }
      const loaded = instance.documents.get(documentName)
      if ((loaded?.getConnectionsCount() ?? 0) >= limits.connectionsPerRoom) throw { reason: 'room-full' }
      if (!loaded && process.memoryUsage().heapUsed > limits.heapBytes) throw { reason: 'server-busy' }
      if (diskLow || (selectFull.get(documentName) as { full: number } | undefined)?.full) connectionConfig.readOnly = true
      if (!token || !auth) return { user: null }
      const result = await auth.verifyAccessToken(token)
      if (!result.ok) throw { reason: result.kind === 'invalid' ? 'session-expired' : 'auth-unavailable' }
      try {
        return { user: await upsertUser(result.subject, token) }
      } catch (error) {
        console.error('Could not save user', error)
        throw { reason: 'auth-unavailable' }
      }
    },

    async onLoadDocument({ document, documentName }) {
      const row = readSnapshot.get(documentName)
      if (row?.snapshot instanceof Uint8Array) Y.applyUpdate(document, row.snapshot)
    },

    // Always store, then check the real size. Above the cap the room goes read-only
    // (cursor moves are awareness messages and do not count).
    async onStoreDocument({ document, documentName }) {
      const snapshot = Y.encodeStateAsUpdate(document)
      storeSnapshot.run(snapshot, documentName)
      if (snapshot.length > limits.roomBytes && !(selectFull.get(documentName) as { full: number } | undefined)?.full) {
        markFull.run(documentName)
        setReadOnly(document, 'board-full')
      }
    },

    async afterUnloadDocument({ documentName }) {
      if (documentName === currentDemo()) nextDemo()
    },

    async onRequest({ request, response }) {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (request.method === 'GET' && url.pathname === '/api/health') send(response, 200, { status: 'ok', version, lastBackup: lastBackup() })
      if (request.method === 'GET' && url.pathname === '/api/demo') send(response, 200, { roomId: currentDemo() })
      if (request.method === 'POST' && url.pathname === '/api/rooms') {
        if (!origins.has(request.headers.origin ?? '')) send(response, 403, { error: 'Open Zort to create a board.' })
        try {
          const user = await requireUser(request)
          if (diskLow) throw new HttpError(507, 'Zort is out of space. Try again later.')
          if ((countRecentRooms.get(user.id) as { n: number }).n >= limits.roomsPerDay) {
            throw new HttpError(429, 'You created many boards today. Try again tomorrow.')
          }
          // A body moves a local board to the server. No body creates a board from a template.
          const body = await readBody(request)
          let snapshot: Uint8Array
          if (body.length) {
            snapshot = normalizeBoardUpdate(body)
          } else {
            const template = url.searchParams.get('template') ?? 'blank'
            if (template !== 'blank' && template !== 'notifications') throw new HttpError(400, 'Unknown board template.')
            snapshot = seeded(template)
          }
          const roomId = randomUUID()
          createRoom(roomId, snapshot, user.id)
          send(response, 201, { roomId })
        } catch (error) {
          if (error === null) throw error
          if (error instanceof HttpError) send(response, error.status, { error: error.message })
          console.error('Could not create room', error)
          send(response, 503, { error: 'Could not create a board. Try again.' })
        }
      }
      const roomId = url.pathname.match(/^\/api\/rooms\/([\w-]{1,48})$/)?.[1]
      if (request.method === 'GET' && roomId && selectRoom.get(roomId)) send(response, 200, { roomId })
      if (!url.pathname.startsWith('/api/') && serveStatic?.(request, response, url.pathname)) throw null
      send(response, 404, { error: 'Not found.' })
    },
  })

  checkDisk()
  const diskTimer = setInterval(checkDisk, 60_000)
  diskTimer.unref()
  server.hocuspocus.configuration.extensions.push({ async onDestroy() { clearInterval(diskTimer) } })

  return { server, db, checkDisk, limits }
}
