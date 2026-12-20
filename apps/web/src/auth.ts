// The only web file that knows about OIDC. Config: VITE_OIDC_ISSUER and VITE_OIDC_CLIENT_ID.
// The session lives in sessionStorage (one tab). The only Cognito-specific part is the
// `logout_uri` parameter in signOut().
import { useSyncExternalStore } from 'react'
import { ErrorResponse, UserManager, WebStorageStateStore } from 'oidc-client-ts'
import type { User } from 'oidc-client-ts'

const issuer = String(import.meta.env.VITE_OIDC_ISSUER ?? '').replace(/\/$/, '')
const clientId = String(import.meta.env.VITE_OIDC_CLIENT_ID ?? '')
export const authEnabled = Boolean(issuer && clientId)

export type Intent = { type: 'share'; localId: string }
export type SignInState = { returnTo: string; intent?: Intent }
export type Account = { email: string | null; name: string }

const returnKey = 'zort:auth-return'
const intentKey = 'zort:auth-intent'
const errorKey = 'zort:auth-error'

const manager = authEnabled ? new UserManager({
  authority: issuer,
  client_id: clientId,
  redirect_uri: `${location.origin}/callback`,
  post_logout_redirect_uri: `${location.origin}/`,
  response_type: 'code',
  scope: 'openid email profile',
  // One refresh path only: getAccessToken() refreshes on demand.
  automaticSilentRenew: false,
  monitorSession: false,
  loadUserInfo: false,
  userStore: new WebStorageStateStore({ store: sessionStorage }),
  stateStore: new WebStorageStateStore({ store: sessionStorage }),
}) : null

let current: User | null = null
let account: Account | null = null
const listeners = new Set<() => void>()

function setUser(user: User | null) {
  current = user
  const email = typeof user?.profile.email === 'string' ? user.profile.email : null
  const name = typeof user?.profile.name === 'string' && user.profile.name.trim() ? user.profile.name.trim() : email?.split('@')[0] ?? ''
  account = user ? { email, name: name.slice(0, 32) } : null
  for (const listener of listeners) listener()
}

export async function initAuth() {
  if (!manager) return
  try {
    setUser(await manager.getUser())
  } catch {
    setUser(null)
  }
}

export function useAccount() {
  return useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }, () => account)
}

function safePath(path: unknown) {
  return typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') ? path : '/'
}

export async function signIn(state: SignInState) {
  if (!manager) throw new Error('Sign-in is not configured.')
  sessionStorage.setItem(returnKey, safePath(state.returnTo))
  await manager.signinRedirect({ state: { returnTo: safePath(state.returnTo), intent: state.intent } })
}

// Runs on /callback. Returns the path to open next.
export async function completeSignIn(): Promise<{ returnTo: string; account: Account | null }> {
  if (!manager) return { returnTo: '/', account: null }
  try {
    const user = await manager.signinRedirectCallback()
    setUser(user)
    const state = (user.state ?? {}) as Partial<SignInState>
    if (state.intent) sessionStorage.setItem(intentKey, JSON.stringify(state.intent))
    return { returnTo: safePath(state.returnTo), account }
  } catch {
    sessionStorage.setItem(errorKey, '1')
    return { returnTo: safePath(sessionStorage.getItem(returnKey)), account: null }
  } finally {
    sessionStorage.removeItem(returnKey)
  }
}

// Read once: the intent is removed before the caller acts on it, so a failure cannot loop.
export function takeIntent(): Intent | null {
  const raw = sessionStorage.getItem(intentKey)
  sessionStorage.removeItem(intentKey)
  try {
    const intent = JSON.parse(raw ?? 'null') as Intent | null
    return intent?.type === 'share' && typeof intent.localId === 'string' ? intent : null
  } catch {
    return null
  }
}

export function takeSignInError() {
  const failed = sessionStorage.getItem(errorKey) === '1'
  sessionStorage.removeItem(errorKey)
  return failed
}

export async function dropSession() {
  await manager?.removeUser()
  setUser(null)
}

let refreshing: Promise<string | null> | undefined

// The access token, refreshed when less than 60 s remain. null: not signed in.
// Throws on a network error during a refresh; the session stays.
export async function getAccessToken(): Promise<string | null> {
  if (!manager || !current) return null
  if ((current.expires_in ?? 0) > 60) return current.access_token
  if (!current.refresh_token) {
    await dropSession()
    return null
  }
  refreshing ??= (async () => {
    try {
      const user = await manager.signinSilent()
      setUser(user)
      return user?.access_token ?? null
    } catch (error) {
      if (error instanceof ErrorResponse && error.error === 'invalid_grant') {
        await dropSession()
        return null
      }
      throw error
    }
  })().finally(() => { refreshing = undefined })
  return refreshing
}

// For the Hocuspocus `token` option: '' is a guest. A refresh network error returns the
// current token while it is still valid, else throws so the provider tries again later.
export async function getSyncToken(): Promise<string> {
  try {
    return await getAccessToken() ?? ''
  } catch (error) {
    if (current && (current.expires_in ?? 0) > 0) return current.access_token
    throw error
  }
}

export async function signOut() {
  if (!manager) return
  const metadata = await manager.metadataService.getMetadata()
  // Cognito: /logout on the hosted domain. ocean-auth: end_session_endpoint.
  const base = metadata.end_session_endpoint ?? `${new URL(String(metadata.authorization_endpoint)).origin}/logout`
  const url = new URL(base)
  const home = `${location.origin}/`
  url.search = new URLSearchParams({
    client_id: clientId,
    logout_uri: home, // Cognito
    post_logout_redirect_uri: home, // standard OIDC
    ...(current?.id_token ? { id_token_hint: current.id_token } : {}),
  }).toString()
  try {
    await manager.revokeTokens(['refresh_token'])
  } catch {
    // Best effort: the session cookie ends at /logout either way.
  }
  await dropSession()
  location.assign(url)
}
