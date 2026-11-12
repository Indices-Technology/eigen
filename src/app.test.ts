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

test('an https (real) issuer refuses to start without keys', () => {
  assert.throws(() => createProvider('https://accounts.indicestech.com'), /JWKS is not set/)
})
