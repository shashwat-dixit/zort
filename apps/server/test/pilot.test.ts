// Hosted pilot (zort-hosted-pilot-approach.md): static files, production origin, guards, demo rotation, backup.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { HocuspocusProvider } from '@hocuspocus/provider'
import WebSocket from 'ws'
import * as Y from 'yjs'
import { Board } from '@zort/board'
import { createAuth } from '../src/auth'
import { createZortServer } from '../src/server'

const origin = 'https://zort.example.test'
const issuer = 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_TEST'
const clientId = 'zort-test-client'
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = publicKey.export({ format: 'jwk' })
const jwks = { keys: [{ kty: 'RSA', n: String(jwk.n), e: String(jwk.e), kid: 'k', alg: 'RS256', use: 'sig' }] }
const b64 = (value: object | Buffer) => Buffer.from(value instanceof Buffer ? value : JSON.stringify(value)).toString('base64url')
function token(sub = 'sub-host') {
  const now = Math.floor(Date.now() / 1000)
  const body = `${b64({ alg: 'RS256', kid: 'k' })}.${b64({ sub, iss: issuer, client_id: clientId, token_use: 'access', iat: now, exp: now + 900 })}`
  return `${body}.${b64(sign('sha256', Buffer.from(body), privateKey))}`
}
const fakeFetch = (async (input: string | URL | Request) => String(input).endsWith('openid-configuration')
  ? Response.json({ userinfo_endpoint: 'https://idp.test/userinfo' })
  : Response.json({ email: 'host@example.com', email_verified: true })) as typeof fetch

const dir = mkdtempSync(join(tmpdir(), 'zort-pilot-'))
const web = join(dir, 'web')
mkdirSync(join(web, 'assets'), { recursive: true })
mkdirSync(join(web, 'landing'), { recursive: true })
writeFileSync(join(web, 'index.html'), '<html><body>landing<script>window.slot = 1</script><script type="module" src="/assets/app.js"></script></body></html>')
writeFileSync(join(web, 'board.html'), '<html><body>board</body></html>')
writeFileSync(join(web, 'assets', 'app.js'), 'console.log(1)')
writeFileSync(join(web, 'landing', 'shot.png'), 'png')
writeFileSync(join(dir, 'secret.txt'), 'outside the web folder')

let free = 10 * 1024 ** 3
const dbPath = join(dir, 'data', 'zort.sqlite')
const { server, db, checkDisk, limits } = createZortServer({
  dbPath, port: 0, auth: createAuth({ issuer, clientId, jwks, fetch: fakeFetch }),
  origins: new Set([origin]), staticDir: web, connectSources: ['wss://zort.example.test', 'https://idp.test'], version: 'abc123',
  limits: { roomsPerDay: 2, connectionsPerRoom: 2, roomBytes: 4000, heapBytes: Number.MAX_SAFE_INTEGER },
  freeBytes: () => free,
})
let base = ''
const providers: HocuspocusProvider[] = []
before(async () => {
  await server.listen()
  base = `http://127.0.0.1:${server.address.port}`
})
after(async () => {
  for (const provider of providers) provider.destroy()
  await server.destroy()
  rmSync(dir, { recursive: true, force: true })
})

class AppSocket extends WebSocket {
  constructor(url: string, protocols?: string | string[]) {
    super(url, protocols, { headers: { Origin: origin } })
  }
}

type Joined = { synced: boolean; reason?: string; scope?: string; doc: Y.Doc; provider: HocuspocusProvider; stateless: string[] }
function joinRoom(room: string) {
  const doc = new Y.Doc()
  const stateless: string[] = []
  return new Promise<Joined>((resolve) => {
    let scope: string | undefined
    const provider: HocuspocusProvider = new HocuspocusProvider({
      url: `${base.replace('http', 'ws')}/sync`, name: room, document: doc, token: '', WebSocketPolyfill: AppSocket,
      onAuthenticated: ({ scope: granted }) => { scope = granted },
      onSynced: ({ state }) => { if (state) resolve({ synced: true, scope, doc, provider, stateless }) },
      onAuthenticationFailed: ({ reason }) => resolve({ synced: false, reason, doc, provider, stateless }),
      onStateless: ({ payload }) => { stateless.push(payload) },
      onClose: () => provider.disconnect(),
    })
    providers.push(provider)
  })
}
const leave = (joined: Joined) => { joined.provider.destroy(); joined.doc.destroy() }
const post = (headers: Record<string, string> = {}) => fetch(`${base}/api/rooms`, { method: 'POST', headers: { Origin: origin, Authorization: `Bearer ${token()}`, ...headers } })
const demo = async () => ((await (await fetch(`${base}/api/demo`)).json()) as { roomId: string }).roomId
const until = async (check: () => boolean, ms = 6000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

test('static files: landing, board routes, cache headers, CSP with the inline script hash', async () => {
  const landing = await fetch(`${base}/`)
  assert.equal(landing.status, 200)
  assert.match(await landing.text(), /landing/)
  assert.equal(landing.headers.get('cache-control'), 'no-cache')
  const csp = landing.headers.get('content-security-policy') ?? ''
  assert.match(csp, /script-src 'self' 'sha256-[\w+/=]+'/)
  assert.match(csp, /connect-src 'self' wss:\/\/zort\.example\.test https:\/\/idp\.test/)
  assert.match(csp, /frame-ancestors 'none'/)
  assert.equal(landing.headers.get('x-content-type-options'), 'nosniff')
  for (const path of ['/r/abc', '/b/new', '/callback']) assert.match(await (await fetch(`${base}${path}`)).text(), /board/, path)
  const asset = await fetch(`${base}/assets/app.js`)
  assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  assert.match(asset.headers.get('content-type') ?? '', /javascript/)
  assert.equal((await fetch(`${base}/landing/shot.png`)).headers.get('cache-control'), 'public, max-age=3600')
})

test('static files: missing files and paths outside the folder get 404', async () => {
  assert.equal((await fetch(`${base}/assets/missing.js`)).status, 404)
  assert.equal((await fetch(`${base}/%2e%2e/secret.txt`)).status, 404)
  assert.equal((await fetch(`${base}/assets/%2e%2e/%2e%2e/secret.txt`)).status, 404)
})

test('health reports the version and the last backup', async () => {
  assert.deepEqual(await (await fetch(`${base}/api/health`)).json(), { status: 'ok', version: 'abc123', lastBackup: null })
})

test('only the production origin may create rooms', async () => {
  const response = await fetch(`${base}/api/rooms`, { method: 'POST', headers: { Origin: 'http://localhost:5173', Authorization: `Bearer ${token()}` } })
  assert.equal(response.status, 403)
})

test('a user may create 2 rooms a day here (30 in production); the next gets 429', async () => {
  assert.equal((await post()).status, 201)
  assert.equal((await post()).status, 201)
  const third = await post()
  assert.equal(third.status, 429)
  assert.match(((await third.json()) as { error: string }).error, /Try again tomorrow/)
})

test('the connection limit rejects one more person with room-full', async () => {
  const room = await demo()
  const first = await joinRoom(room)
  const second = await joinRoom(room)
  const third = await joinRoom(room)
  assert.ok(first.synced && second.synced)
  assert.equal(third.reason, 'room-full')
  for (const joined of [first, second, third]) leave(joined)
})

test('a room above the size cap is stored, marked full and goes read-only', async () => {
  const response = await post({ Authorization: `Bearer ${token('sub-big')}` })
  const { roomId } = await response.json() as { roomId: string }
  const editor = await joinRoom(roomId)
  assert.ok(editor.synced)
  new Board(editor.doc).setMeta('prompt', 'x'.repeat(5000))
  await until(() => editor.stateless.length > 0)
  assert.deepEqual(JSON.parse(editor.stateless[0]), { readOnly: 'board-full' })
  const row = db.prepare('SELECT full, length(snapshot) AS size FROM rooms WHERE id = ?').get(roomId) as { full: number; size: number }
  assert.equal(row.full, 1)
  assert.ok(row.size > 4000, 'the edit that crossed the cap is stored')
  const late = await joinRoom(roomId)
  assert.equal(late.scope, 'readonly')
  // Edits from read-only connections, old and new, do not reach the server's document.
  new Board(late.doc).setMeta('title', 'Changed by a late reader')
  new Board(editor.doc).setMeta('title', 'Changed by the first editor')
  await new Promise((resolve) => setTimeout(resolve, 400))
  const live = server.hocuspocus.documents.get(roomId)!
  assert.equal(live.getMap('meta').get('title'), 'Untitled board')
  leave(editor)
  leave(late)
})

test('the demo gets a new room after the last person leaves', async () => {
  const before = await demo()
  const visitor = await joinRoom(before)
  assert.ok(visitor.synced)
  new Board(visitor.doc).setMeta('title', 'Spoiled')
  await new Promise((resolve) => setTimeout(resolve, 300))
  leave(visitor)
  await until(() => !server.hocuspocus.documents.has(before))
  await until(() => db.prepare("SELECT value FROM settings WHERE key = 'demo'").get() !== undefined
    && (db.prepare("SELECT value FROM settings WHERE key = 'demo'").get() as { value: string }).value !== before)
  const next = await demo()
  assert.notEqual(next, before)
  const fresh = await joinRoom(next)
  assert.equal(new Board(fresh.doc).read().title, 'Design a notification service')
  leave(fresh)
})

test('a server near its memory limit refuses rooms that are not loaded yet with server-busy', async () => {
  limits.heapBytes = 0
  try {
    const { roomId } = await (await post({ Authorization: `Bearer ${token('sub-heap')}` })).json() as { roomId: string }
    const joined = await joinRoom(roomId)
    assert.equal(joined.reason, 'server-busy')
    leave(joined)
  } finally {
    limits.heapBytes = Number.MAX_SAFE_INTEGER
  }
})

test('low disk stops new rooms with 507 and makes new connections read-only', async () => {
  free = 1024
  checkDisk()
  try {
    assert.equal((await post({ Authorization: `Bearer ${token('sub-disk')}` })).status, 507)
    const joined = await joinRoom(await demo())
    assert.equal(joined.scope, 'readonly')
    leave(joined)
  } finally {
    free = 10 * 1024 ** 3
    checkDisk()
  }
})

test('backup.ts writes a consistent copy next to the database', () => {
  execFileSync(process.execPath, ['--import', 'tsx', join(import.meta.dirname, '../src/backup.ts')], { env: { ...process.env, ZORT_DB_PATH: dbPath } })
  const copy = join(dir, 'data', 'backup.sqlite')
  assert.ok(existsSync(copy))
  const backup = new DatabaseSync(copy)
  assert.ok((backup.prepare('SELECT COUNT(*) AS n FROM rooms').get() as { n: number }).n > 0)
  backup.close()
})

test('migration 2 upgrades a version 1 database', () => {
  const old = join(dir, 'old.sqlite')
  const legacy = new DatabaseSync(old)
  legacy.exec(`CREATE TABLE rooms (id TEXT PRIMARY KEY, snapshot BLOB NOT NULL);
    CREATE TABLE users (id TEXT PRIMARY KEY, cognito_sub TEXT NOT NULL UNIQUE, email TEXT, email_verified INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    ALTER TABLE rooms ADD COLUMN owner_id TEXT REFERENCES users(id);
    INSERT INTO rooms (id, snapshot) VALUES ('old-room', x'00');
    PRAGMA user_version = 1;`)
  legacy.close()
  const upgraded = createZortServer({ dbPath: old, port: 0, auth: null, freeBytes: () => free })
  const row = upgraded.db.prepare("SELECT created_at, full FROM rooms WHERE id = 'old-room'").get() as { created_at: string | null; full: number }
  assert.deepEqual({ ...row }, { created_at: null, full: 0 })
  assert.equal((upgraded.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, 2)
  upgraded.db.close()
})
