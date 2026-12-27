import { securityHeaders } from './security.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { createApp } from './app.ts'
import { generateSigningKey } from './keygen.ts'
import { createProvider } from './oidc.ts'

const issuer = 'http://localhost:4200'
const signingKey = generateSigningKey()

async function start(t: { after: (fn: () => void) => void }) {
  const server = createApp({ issuer, jwks: { keys: [signingKey] } }).listen(0)
  t.after(() => server.close())
  return `http://localhost:${(server.address() as AddressInfo).port}`
}

test('health', async (t) => {
  const res = await fetch(`${await start(t)}/health`)
  assert.deepEqual(await res.json(), { ok: true })
})

test('publishes an OIDC discovery document for the configured issuer', async (t) => {
  const base = await start(t)
  const res = await fetch(`${base}/.well-known/openid-configuration`)
  assert.equal(res.status, 200)
  const doc = await res.json()
  // Apps compare this exact string against every token's `iss`.
  assert.equal(doc.issuer, issuer)
  // Endpoint URLs come from the request's host, not the issuer. In production
  // they match only if Eigen sees the real host and https (see proxy in oidc.ts).
  assert.equal(doc.jwks_uri, `${base}/jwks`)
  assert.ok(doc.code_challenge_methods_supported.includes('S256'), 'PKCE must be on')
  assert.deepEqual(doc.id_token_signing_alg_values_supported, ['ES256'])
})

test('/jwks publishes the public half of our key and never the private part', async (t) => {
  const { keys } = await (await fetch(`${await start(t)}/jwks`)).json()
  assert.equal(keys.length, 1)
  const [key] = keys
  assert.equal(key.x, signingKey.x, 'not our key: dev keys in use?')
  assert.equal(key.alg, 'ES256')
  assert.equal(key.d, undefined, 'private key leaked')
  assert.match(key.kid, /^[\w-]{43}$/, 'kid should be the RFC 7638 thumbprint')
})

test('an https (real) issuer refuses to start with any dev fallback, and names each one', () => {
  assert.throws(
    () => createProvider({ issuer: 'https://accounts.indicestech.com' }),
    /JWKS.*DATABASE_URL.*COOKIE_KEYS.*WHATSAPP.*RESEND/,
  )
})

test('pages carry the security headers', async (t) => {
  const res = await fetch(`${await start(t)}/`)
  const csp = res.headers.get('content-security-policy') ?? ''
  assert.match(csp, /default-src 'none'/)
  assert.match(csp, /frame-ancestors 'none'/)
  // Allows no script; only oidc-provider's account-switch page adds one hash (signin.test.ts).
  assert.match(csp, /script-src 'report-sample';/, 'no scripts allowed at all')
  assert.equal(res.headers.get('x-frame-options'), 'DENY')
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.equal(res.headers.get('x-powered-by'), null)
})

test('a form post from another site is refused', async (t) => {
  const res = await fetch(`${await start(t)}/account/signout-everywhere`, {
    method: 'POST',
    headers: { origin: 'https://evil.example' },
  })
  assert.equal(res.status, 403)
})

test('form-action lets sign-in return to web apps and to native apps by their scheme, never "null"', () => {
  let csp = ''
  const res = { set: (h: Record<string, string>) => (csp = h['Content-Security-Policy']) }
  securityHeaders('https://accounts.example', [
    { client_id: 'web', redirect_uris: ['https://shop.example/callback'] },
    { client_id: 'mobile', redirect_uris: ['com.example.app:/oauth'] },
  ])({} as never, res as never, () => {})
  assert.match(csp, /form-action 'self' https:\/\/shop\.example com\.example\.app:;/)
  assert.doesNotMatch(csp, /\bnull\b/)
})
