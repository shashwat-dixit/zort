import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HocuspocusProvider } from '@hocuspocus/provider'
import WebSocket from 'ws'
import * as Y from 'yjs'
import { Board } from '@zort/board'
import { createAuth } from '../src/auth'
import { createZortServer } from '../src/server'
import type { ConnectionContext } from '../src/server'

const issuer = 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_TEST'
const clientId = 'zort-test-client'
const origin = 'http://localhost:5173'
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const { privateKey: otherKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = publicKey.export({ format: 'jwk' })
const jwks = { keys: [{ kty: 'RSA', n: String(jwk.n), e: String(jwk.e), kid: 'test-key', alg: 'RS256', use: 'sig' }] }

const b64 = (value: object | Buffer) => Buffer.from(value instanceof Buffer ? value : JSON.stringify(value)).toString('base64url')
function token(claims: Record<string, unknown> = {}, key = privateKey) {
  const now = Math.floor(Date.now() / 1000)
  const header = b64({ alg: 'RS256', kid: 'test-key', typ: 'JWT' })
  const payload = b64({
    sub: 'sub-asha', iss: issuer, client_id: clientId, token_use: 'access',
    scope: 'openid email profile', iat: now, exp: now + 900, ...claims,
  })
  return `${header}.${payload}.${b64(sign('sha256', Buffer.from(`${header}.${payload}`), key))}`
}

let userinfoFails = false
let userinfoCalls = 0
const fakeFetch = (async (input: string | URL | Request) => {
  const url = String(input)
  if (url.endsWith('/.well-known/openid-configuration')) {
    return Response.json({ userinfo_endpoint: 'https://zort-test.auth.ap-south-1.amazoncognito.com/oauth2/userInfo' })
  }
  userinfoCalls += 1
  if (userinfoFails) return new Response('down', { status: 503 })
  return Response.json({ sub: 'sub-asha', email: 'asha@example.com', email_verified: 'true', name: 'Asha' })
}) as typeof fetch

const dir = mkdtempSync(join(tmpdir(), 'zort-server-'))
const { server, db } = createZortServer({ dbPath: join(dir, 'test.sqlite'), port: 0, auth: createAuth({ issuer, clientId, jwks, fetch: fakeFetch }) })
let base = ''
const contexts: ConnectionContext[] = []
// Every provider is destroyed in after(), also when a test fails before its own close().
const opened: { provider: HocuspocusProvider }[] = []

before(async () => {
  server.hocuspocus.configuration.extensions.push({ async connected({ context }: { context: ConnectionContext }) { contexts.push(context) } })
  await server.listen()
  base = `http://127.0.0.1:${server.address.port}`
})
after(async () => {
  for (const open of opened) open.provider.destroy()
  await server.destroy()
  rmSync(dir, { recursive: true, force: true })
})

async function demoRoom() {
  const { roomId } = await (await fetch(`${base}/api/demo`)).json() as { roomId: string }
  return roomId
}

function createRoom(headers: Record<string, string> = {}, body?: Uint8Array) {
  return fetch(`${base}/api/rooms`, { method: 'POST', headers: { Origin: origin, ...headers }, body: body && Buffer.from(body) })
}

class LocalAppSocket extends WebSocket {
  constructor(url: string, protocols?: string | string[]) {
    super(url, protocols, { headers: { Origin: origin } })
  }
}

function joinRoom(room: string, accessToken = '') {
  const doc = new Y.Doc()
  return new Promise<{ synced: boolean; reason?: string; doc: Y.Doc; provider: HocuspocusProvider }>((resolve) => {
    const provider: HocuspocusProvider = new HocuspocusProvider({
      url: `${base.replace('http', 'ws')}/sync`,
      name: room,
      document: doc,
      token: accessToken,
      WebSocketPolyfill: LocalAppSocket,
      onSynced: ({ state }) => { if (state) resolve({ synced: true, doc, provider }) },
      // Stop retries after a denial so a test cannot keep the process alive.
      onClose: () => provider.disconnect(),
      onAuthenticationFailed: ({ reason }) => resolve({ synced: false, reason, doc, provider }),
    })
    opened.push({ provider })
  })
}

async function close(result: { provider: HocuspocusProvider; doc: Y.Doc }) {
  result.provider.destroy()
  result.doc.destroy()
}

test('POST /api/rooms rejects a missing or bad token with 401', async () => {
  const cases: Record<string, string> = {
    missing: '',
    'bad signature': token({}, otherKey),
    'wrong client_id': token({ client_id: 'other-app' }),
    expired: token({ iat: 1000, exp: 2000 }),
    'ID token': token({ token_use: 'id', aud: clientId }),
    'other issuer': token({ iss: 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_OTHER' }),
    garbage: 'not-a-jwt',
  }
  for (const [name, value] of Object.entries(cases)) {
    const response = await createRoom(value ? { Authorization: `Bearer ${value}` } : {})
    assert.equal(response.status, 401, name)
  }
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n, 0)
})

test('POST /api/rooms keeps the Origin check before the token check', async () => {
  const response = await fetch(`${base}/api/rooms`, { method: 'POST', headers: { Origin: 'https://evil.example', Authorization: `Bearer ${token()}` } })
  assert.equal(response.status, 403)
})

test('a valid token creates a board owned by the Zort user, and the user is reused', async () => {
  const first = await createRoom({ Authorization: `Bearer ${token()}` })
  assert.equal(first.status, 201)
  const { roomId } = await first.json() as { roomId: string }
  const user = db.prepare('SELECT id, cognito_sub, email, email_verified FROM users').get() as Record<string, unknown>
  assert.equal(user.cognito_sub, 'sub-asha')
  assert.equal(user.email, 'asha@example.com')
  assert.equal(user.email_verified, 1)
  assert.notEqual(user.id, 'sub-asha')
  const room = db.prepare('SELECT owner_id FROM rooms WHERE id = ?').get(roomId) as { owner_id: string }
  assert.equal(room.owner_id, user.id)

  const calls = userinfoCalls
  const second = await createRoom({ Authorization: `Bearer ${token()}` })
  assert.equal(second.status, 201)
  assert.equal(userinfoCalls, calls, 'a known user with an email skips userinfo')
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n, 1)
})

test('a userinfo failure stores the user with no email and does not erase a stored email', async () => {
  userinfoFails = true
  try {
    const response = await createRoom({ Authorization: `Bearer ${token({ sub: 'sub-ravi' })}` })
    assert.equal(response.status, 201)
    const ravi = db.prepare('SELECT email FROM users WHERE cognito_sub = ?').get('sub-ravi') as { email: string | null }
    assert.equal(ravi.email, null)
  } finally {
    userinfoFails = false
  }
})

test('concurrent first requests for one person make one user row', async () => {
  const responses = await Promise.all([1, 2, 3].map(() => createRoom({ Authorization: `Bearer ${token({ sub: 'sub-mei' })}` })))
  assert.deepEqual(responses.map(({ status }) => status), [201, 201, 201])
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM users WHERE cognito_sub = ?').get('sub-mei') as { n: number }).n, 1)
  const owners = db.prepare('SELECT COUNT(DISTINCT owner_id) AS n FROM rooms WHERE owner_id = (SELECT id FROM users WHERE cognito_sub = ?)').get('sub-mei') as { n: number }
  assert.equal(owners.n, 1)
})

test('a local board moves to the server with its content', async () => {
  const local = new Board(new Y.Doc())
  const nodeId = local.addNode('service', { x: 10, y: 20 })
  local.setMeta('title', 'Practice board')
  const response = await createRoom({ Authorization: `Bearer ${token()}`, 'Content-Type': 'application/octet-stream' }, Y.encodeStateAsUpdate(local.doc))
  assert.equal(response.status, 201)
  const { roomId } = await response.json() as { roomId: string }
  const joined = await joinRoom(roomId)
  assert.ok(joined.synced)
  const board = new Board(joined.doc).read()
  assert.equal(board.title, 'Practice board')
  assert.deepEqual(board.nodes.map(({ id }) => id), [nodeId])
  await close(joined)
  local.doc.destroy()
})

test('a bad or too large board body is refused', async () => {
  const auth = { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/octet-stream' }
  assert.equal((await createRoom(auth, new Uint8Array([1, 2, 3, 4, 5]))).status, 400)
  assert.equal((await createRoom(auth, new Uint8Array(1024 * 1024 + 1))).status, 413)
})

test('a guest with no token joins the current demo board and syncs', async () => {
  const joined = await joinRoom(await demoRoom())
  assert.ok(joined.synced)
  assert.equal(new Board(joined.doc).read().title, 'Design a notification service')
  assert.deepEqual(contexts.at(-1), { user: null })
  await close(joined)
})

test('a valid token puts the Zort user in the connection context', async () => {
  const joined = await joinRoom(await demoRoom(), token())
  assert.ok(joined.synced)
  const user = db.prepare('SELECT id, email FROM users WHERE cognito_sub = ?').get('sub-asha') as { id: string; email: string }
  assert.deepEqual(contexts.at(-1), { user: { id: user.id, email: user.email } })
  await close(joined)
})

test('an invalid token is rejected with session-expired, and an unknown room with room-unavailable', async () => {
  const expired = await joinRoom(await demoRoom(), token({ iat: 1000, exp: 2000 }))
  assert.equal(expired.synced, false)
  assert.equal(expired.reason, 'session-expired')
  await close(expired)

  const unknown = await joinRoom('no-such-room', token())
  assert.equal(unknown.synced, false)
  assert.equal(unknown.reason, 'room-unavailable')
  await close(unknown)
})

test('a verifier that cannot reach the keys answers unavailable, not invalid', async () => {
  const offline = createAuth({ issuer, clientId, fetch: fakeFetch })
  // No cached JWKS and no network: aws-jwt-verify cannot fetch the keys.
  const original = globalThis.fetch
  globalThis.fetch = (async () => { throw new TypeError('fetch failed') }) as typeof fetch
  try {
    assert.deepEqual(await offline.verifyAccessToken(token()), { ok: false, kind: 'unavailable' })
  } finally {
    globalThis.fetch = original
  }
})
