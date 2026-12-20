import { resolve } from 'node:path'
import { createAuth } from './auth'
import { createZortServer } from './server'

const root = resolve(import.meta.dirname, '../../..')
// One root .env.local holds VITE_OIDC_ISSUER and VITE_OIDC_CLIENT_ID for the web app and this server.
try {
  process.loadEnvFile(resolve(root, '.env.local'))
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
}

const issuer = process.env.VITE_OIDC_ISSUER?.replace(/\/$/, '')
const clientId = process.env.VITE_OIDC_CLIENT_ID
const auth = issuer && clientId ? createAuth({ issuer, clientId }) : null
if (!auth) console.warn('Sign-in is not configured (VITE_OIDC_ISSUER, VITE_OIDC_CLIENT_ID). Guests only; new server boards are off.')

const { server } = createZortServer({
  dbPath: resolve(process.env.ZORT_DB_PATH || resolve(root, '.zort/prototype.sqlite')),
  auth,
})

await server.listen()
console.log('Zort sync is listening on http://127.0.0.1:1234')
