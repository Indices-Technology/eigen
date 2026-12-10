import * as client from 'openid-client'

/**
 * Eigen as a client of Google (ADR-0004). Eigen does to Google exactly what
 * apps do to Eigen: authorization code + PKCE, then a signed ID token.
 * openid-client checks the token's signature against Google's keys, its
 * issuer, audience, expiry and nonce. MarketX skipped the signature check.
 */

const cache = new Map<string, Promise<client.Configuration>>()

/**
 * Google's endpoints and keys, discovered once per process (a failure is
 * retried on the next sign-in). `server` is only ever changed by tests,
 * which run a fake Google on http://localhost.
 */
export function googleConfig(google: { clientId: string; clientSecret: string; server?: string }) {
  const server = google.server ?? 'https://accounts.google.com'
  let found = cache.get(server)
  if (!found) {
    const insecure = server.startsWith('http:') ? { execute: [client.allowInsecureRequests] } : undefined
    found = client.discovery(new URL(server), google.clientId, google.clientSecret, undefined, insecure)
    found.catch(() => cache.delete(server))
    cache.set(server, found)
  }
  return found
}

export interface GoogleFlow {
  uid: string
  verifier: string
  state: string
  nonce: string
}

export async function googleAuthUrl(config: client.Configuration, redirectUri: string) {
  const flow = {
    verifier: client.randomPKCECodeVerifier(),
    state: client.randomState(),
    nonce: client.randomNonce(),
  }
  const url = client.buildAuthorizationUrl(config, {
    redirect_uri: redirectUri,
    scope: 'openid email',
    code_challenge: await client.calculatePKCECodeChallenge(flow.verifier),
    code_challenge_method: 'S256',
    state: flow.state,
    nonce: flow.nonce,
    prompt: 'select_account', // as MarketX: let people pick which Google account
  })
  return { url, flow }
}

/** Google's verified answer: who this is. Throws on any failed check. */
export async function googleCallback(config: client.Configuration, currentUrl: URL, flow: Omit<GoogleFlow, 'uid'>) {
  const tokens = await client.authorizationCodeGrant(config, currentUrl, {
    pkceCodeVerifier: flow.verifier,
    expectedState: flow.state,
    expectedNonce: flow.nonce,
    idTokenExpected: true,
  })
  const claims = tokens.claims()!
  return {
    subject: claims.sub,
    email: typeof claims.email === 'string' ? claims.email.toLowerCase() : undefined,
    emailVerified: claims.email_verified === true,
  }
}
