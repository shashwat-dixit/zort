// The only Cognito-specific module on the server. At the switch to ocean-auth,
// replace the verifier in this file (jose with `audience: clientId`, `typ: at+jwt`).
// The rest of the server sees only `verifyAccessToken` and `fetchProfile`.
import { CognitoJwtVerifier } from 'aws-jwt-verify'
import {
  FetchError, JwksNotAvailableInCacheError, JwksValidationError, JwtBaseError,
} from 'aws-jwt-verify/error'
import type { Jwks } from 'aws-jwt-verify/jwk'

export type Verification =
  | { ok: true; subject: string }
  // invalid: the token is bad (signature, claims, expiry). unavailable: it cannot be checked now.
  | { ok: false; kind: 'invalid' | 'unavailable' }

export type Profile = { email: string | null; emailVerified: boolean; name: string | null }

export type Auth = {
  verifyAccessToken(token: string): Promise<Verification>
  fetchProfile(token: string): Promise<Profile | null>
}

type Options = {
  issuer: string
  clientId: string
  // Tests pass a JWKS and a fetch so no network is used.
  jwks?: Jwks
  fetch?: typeof fetch
}

const cognitoIssuer = /^https:\/\/cognito-idp\.[a-z0-9-]+\.amazonaws\.com\/([\w-]+)$/

export function createAuth({ issuer, clientId, jwks, fetch: fetcher = fetch }: Options): Auth {
  const userPoolId = issuer.match(cognitoIssuer)?.[1]
  if (!userPoolId) throw new Error('VITE_OIDC_ISSUER must be a Cognito issuer URL (https://cognito-idp.<region>.amazonaws.com/<poolId>)')
  // Cognito access tokens have no "aud". The verifier checks client_id and token_use instead.
  const verifier = CognitoJwtVerifier.create({ userPoolId, tokenUse: 'access', clientId })
  if (jwks) verifier.cacheJwks(jwks)

  let userinfoEndpoint: Promise<string> | undefined
  function discoverUserinfo() {
    userinfoEndpoint ??= fetcher(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(3000) })
      .then(async (response) => {
        if (!response.ok) throw new Error(`discovery ${response.status}`)
        const { userinfo_endpoint: endpoint } = await response.json() as { userinfo_endpoint?: unknown }
        if (typeof endpoint !== 'string') throw new Error('discovery has no userinfo_endpoint')
        return endpoint
      })
      .catch((error: unknown) => {
        userinfoEndpoint = undefined // try discovery again next time
        throw error
      })
    return userinfoEndpoint
  }

  return {
    async verifyAccessToken(token) {
      try {
        const payload = await verifier.verify(token)
        return { ok: true, subject: payload.sub }
      } catch (error) {
        const unavailable = error instanceof FetchError || error instanceof JwksValidationError
          || error instanceof JwksNotAvailableInCacheError || !(error instanceof JwtBaseError)
        return { ok: false, kind: unavailable ? 'unavailable' : 'invalid' }
      }
    },

    // Cognito access tokens carry no email or name, so read them from the standard
    // OIDC userinfo endpoint. A failure returns null; the caller continues without it.
    async fetchProfile(token) {
      try {
        const endpoint = await discoverUserinfo()
        const response = await fetcher(endpoint, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(3000),
        })
        if (!response.ok) return null
        const claims = await response.json() as Record<string, unknown>
        const email = typeof claims.email === 'string' ? claims.email.slice(0, 320) : null
        return {
          email,
          emailVerified: claims.email_verified === true || claims.email_verified === 'true',
          name: typeof claims.name === 'string' ? claims.name.slice(0, 100) : null,
        }
      } catch {
        return null
      }
    },
  }
}
