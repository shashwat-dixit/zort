import { resolve } from 'node:path'
import { createAuth } from './auth'
import { createZortServer, localOrigins } from './server'

const root = resolve(import.meta.dirname, '../../..')
// One root .env.local holds VITE_OIDC_ISSUER and VITE_OIDC_CLIENT_ID for the web app and this server.
// In the container the same variables come from the compose file.
try {
  process.loadEnvFile(resolve(root, '.env.local'))
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
}

const env = process.env
const issuer = env.VITE_OIDC_ISSUER?.replace(/\/$/, '')
const clientId = env.VITE_OIDC_CLIENT_ID
const auth = issuer && clientId ? createAuth({ issuer, clientId }) : null
if (!auth) console.warn('Sign-in is not configured (VITE_OIDC_ISSUER, VITE_OIDC_CLIENT_ID). Guests only; new server boards are off.')

// Production (hosted pilot): ZORT_ORIGINS=https://zort.shashwatdixit.com, ZORT_HOST=0.0.0.0,
// ZORT_STATIC_DIR=/app/web, ZORT_CONNECT_SRC=<Cognito hosted domain>, ZORT_VERSION=<git sha>.
const origins = env.ZORT_ORIGINS ? new Set(env.ZORT_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean)) : localOrigins
const connectSources = [
  ...[...origins].filter((origin) => origin.startsWith('https://')).map((origin) => origin.replace(/^https:/, 'wss:')),
  ...(issuer ? [new URL(issuer).origin] : []),
  ...(env.ZORT_CONNECT_SRC ?? '').split(/[\s,]+/).filter(Boolean),
]

const port = Number(env.ZORT_PORT || 1234)
const { server } = createZortServer({
  dbPath: resolve(env.ZORT_DB_PATH || resolve(root, '.zort/prototype.sqlite')),
  port,
  host: env.ZORT_HOST || '127.0.0.1',
  auth,
  origins,
  staticDir: env.ZORT_STATIC_DIR || undefined,
  connectSources,
  version: env.ZORT_VERSION || 'dev',
})

await server.listen()
console.log(`Zort is listening on ${env.ZORT_HOST || '127.0.0.1'}:${port}`)
