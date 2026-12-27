import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import Provider, { interactionPolicy } from 'oidc-provider'
import { hashPassword } from './accounts.ts'
import { createApp } from './app.ts'
import { migrate } from './db/migrate.ts'
import { testSchema } from './db/testDb.ts'
import { generateSigningKey } from './keygen.ts'

// Every sign-in method, end to end, the way an app like MarketX uses Eigen:
// authorization code + PKCE, Eigen's screens, code exchange, then checking
// the ID token against /jwks. A small browser (fetch + cookie jars) clicks
// through; Google is a second, real OIDC server standing in for Google.

const EIGEN = 'http://localhost:4200' // Eigen's issuer in tests
const REDIRECT = 'http://localhost:9999/callback' // the app
const NATIVE = 'com.example.app:/oauth' // a mobile app's return address
const STRONG = 'Correct-horse-1'
const PHONE = '+2348012345678'
const b64url = (b: Buffer) => b.toString('base64url')

interface Harness {
  base: string
  db: import('pg').ClientBase
  outbox: { to: string; text: string }[]
  google: { user: { sub: string; email: string; email_verified: boolean } }
  go: Browser
}
type Browser = (url: string, init?: RequestInit) => Promise<Response>

async function listen(t: TestContext, handler: http.RequestListener) {
  const server = http.createServer(handler)
  await new Promise<void>((r) => server.listen(0, r))
  t.after(() => server.close())
  return `http://localhost:${(server.address() as AddressInfo).port}`
}

/** A stand-in for accounts.google.com: a real OIDC server that signs in `user`. */
async function fakeGoogle(t: TestContext) {
  const user = { sub: 'google-sub-1', email: 'ada@gmail.com', email_verified: true }
  const app = express()
  const base = await listen(t, app)
  const provider = new Provider(base, {
    clients: [{ client_id: 'eigen', client_secret: 'google-secret', redirect_uris: [`${EIGEN}/callback/google`] }],
    async findAccount(_ctx, id) {
      return { accountId: id, claims: async () => ({ sub: id, email: user.email, email_verified: user.email_verified }) }
    },
    claims: { openid: ['sub'], email: ['email', 'email_verified'] },
    conformIdTokenClaims: false,
    features: { devInteractions: { enabled: false } },
    // Real Google understands prompt=select_account; teach the fake.
    interactions: { url: (_ctx, i) => `/i/${i.uid}`, policy: [...interactionPolicy.base(), new interactionPolicy.Prompt({ name: 'select_account', requestable: true })] as never },
  })
  // "The person picks their Google account": signs in and consents at once.
  app.get('/i/:uid', async (req, res) => {
    const d = await provider.interactionDetails(req, res)
    if (d.prompt.name === 'login') {
      return provider.interactionFinished(req, res, { login: { accountId: user.sub } }, { mergeWithLastSubmission: false })
    }
    if (d.prompt.name === 'select_account') {
      return provider.interactionFinished(req, res, { select_account: {} }, { mergeWithLastSubmission: true })
    }
    const grant = new provider.Grant({ accountId: user.sub, clientId: 'eigen' })
    grant.addOIDCScope('openid email')
    await provider.interactionFinished(req, res, { consent: { grantId: await grant.save() } }, { mergeWithLastSubmission: true })
  })
  app.use(provider.callback())
  return { base, user }
}

/** A tiny browser: per-host cookie jars, follows redirects, stops at the app. */
function browser(eigenBase: string): Browser {
  const jars = new Map<string, Map<string, string>>()
  const real = (u: URL) => (u.origin === EIGEN ? new URL(u.pathname + u.search, eigenBase) : u)
  const go = async (input: string, init: RequestInit = {}, from?: URL, hops = 0): Promise<Response> => {
    if (hops > 20) throw new Error(`redirect loop at ${input}`) // browsers stop at ~20 too
    const url = real(new URL(input, from ?? eigenBase))
    const jar = jars.get(url.host) ?? new Map<string, string>()
    jars.set(url.host, jar)
    const res = await fetch(url, {
      ...init,
      redirect: 'manual',
      headers: { ...init.headers, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
    })
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';')
      const i = pair.indexOf('=')
      if (/expires=Thu, 01 Jan 1970/i.test(c) || pair.slice(i + 1) === '') jar.delete(pair.slice(0, i))
      else jar.set(pair.slice(0, i), pair.slice(i + 1))
    }
    const location = res.headers.get('location')
    if (location && !location.startsWith(REDIRECT) && !location.startsWith(NATIVE)) return go(location, {}, url, hops + 1)
    return res
  }
  return (url, init) => go(url, init)
}

async function harness(t: TestContext): Promise<Harness | null> {
  const db = await testSchema(t)
  if (!db) return null
  await migrate(db.client)
  const outbox: Harness['outbox'] = []
  const google = await fakeGoogle(t)
  const base = await listen(t, createApp({
    issuer: EIGEN,
    jwks: { keys: [generateSigningKey()] },
    db: db.client,
    cookieKeys: ['test-cookie-key'],
    devOutbox: outbox,
    google: { clientId: 'eigen', clientSecret: 'google-secret', server: google.base },
    clients: [{
      client_id: 'app',
      client_name: 'Test App',
      logo_uri: 'https://app.example/logo.svg',
      token_endpoint_auth_method: 'none', // public client: PKCE is its proof
      redirect_uris: [REDIRECT],
      post_logout_redirect_uris: [REDIRECT + '/signed-out'],
      grant_types: ['authorization_code', 'refresh_token'],
    }, {
      // Like marketx-mobile: a native app whose code is redeemed by its server.
      client_id: 'native',
      client_secret: 'native-secret',
      application_type: 'native',
      redirect_uris: [NATIVE],
    }],
  }) as unknown as http.RequestListener)
  return { base, db: db.client, outbox, google, go: browser(base) }
}

const form = (fields: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields),
})
const uidOf = async (res: Response) => (await res.clone().text()).match(/\/interaction\/([\w-]+)/)![1]
const lastCode = (h: Harness) => h.outbox.at(-1)!.text.match(/\b(\d{6})\b/)![1]
/** Reset messages are sent after the reply (no timing leak); wait for them. */
const delivered = async (h: Harness, n: number) => {
  for (let i = 0; i < 100 && h.outbox.length < n; i++) await new Promise((r) => setTimeout(r, 20))
}
const lastLink = (h: Harness) => new URL(h.outbox.at(-1)!.text.match(/https?:\/\/\S+/)![0])

/** Starts an app's sign-in; returns the PKCE verifier and Eigen's first screen. */
async function startSignIn(h: Harness, extra: Record<string, string> = {}) {
  const verifier = b64url(randomBytes(32))
  const state = b64url(randomBytes(16))
  const params = new URLSearchParams({
    client_id: 'app', response_type: 'code', redirect_uri: REDIRECT, scope: 'openid email phone', state,
    code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', ...extra,
  })
  const page = await h.go(`/auth?${params}`)
  return { verifier, state, page, uid: await uidOf(page) }
}

/** Code -> tokens, then checks the ID token the way any app would. */
async function finishSignIn(h: Harness, res: Response, verifier: string) {
  const location = res.headers.get('location')
  assert.ok(location?.startsWith(REDIRECT), `expected redirect to the app, got ${res.status}: ${(await res.text()).slice(0, 300)}`)
  const code = new URL(location!).searchParams.get('code')!
  const tokenRes = await fetch(`${h.base}/token`, form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: 'app', code_verifier: verifier }))
  assert.equal(tokenRes.status, 200, await tokenRes.clone().text())
  const tokens = await tokenRes.json()
  const [hd, p, sig] = tokens.id_token.split('.')
  const header = JSON.parse(Buffer.from(hd, 'base64url').toString())
  const { keys } = await (await fetch(`${h.base}/jwks`)).json()
  const jwk = keys.find((k: { kid: string }) => k.kid === header.kid)
  assert.ok(
    verify('sha256', Buffer.from(`${hd}.${p}`), { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')),
    'ID token signature does not verify against /jwks',
  )
  return { ...tokens, code, claims: JSON.parse(Buffer.from(p, 'base64url').toString()) }
}

async function addAccount(h: Harness, a: { email?: string; phone?: string; password?: string; emailVerified?: boolean; phoneVerified?: boolean; disabled?: boolean }) {
  const { rows } = await h.db.query(
    `insert into accounts (email, email_verified_at, phone, phone_verified_at, password_hash, disabled_at)
     values ($1, case when $2 then now() end, $3, case when $4 then now() end, $5, case when $6 then now() end) returning id`,
    [a.email ?? null, a.emailVerified ?? true, a.phone ?? null, a.phoneVerified ?? true, a.password ? await hashPassword(a.password) : null, a.disabled ?? false],
  )
  return rows[0].id as string
}

test('header: sign-in pages show the Indices mark, an arrow and the app signing in', async (t) => {
  const h = await harness(t)
  if (!h) return
  const { page } = await startSignIn(h)
  const html = await page.text()
  assert.match(html, /class="mark"/)
  assert.match(html, /<img class="app" src="https:\/\/app\.example\/logo\.svg" alt="Test App"/)
  assert.match(html, /continue to <strong>Test App<\/strong>/)
  assert.match(page.headers.get('content-security-policy') ?? '', /img-src 'self' data: https:\/\/app\.example\/logo\.svg;/)
})

// ── Password ───────────────────────────────────────────────────────────────

test('password: phone + password gives a verifiable ES256 ID token; the code works once', async (t) => {
  const h = await harness(t)
  if (!h) return
  const id = await addAccount(h, { email: 'ada@example.com', phone: PHONE, password: STRONG })
  const { uid, verifier } = await startSignIn(h)
  const res = await h.go(`/interaction/${uid}/login`, form({ identifier: '0801 234 5678', password: STRONG }))
  const tokens = await finishSignIn(h, res, verifier)
  assert.equal(tokens.claims.iss, EIGEN)
  assert.equal(tokens.claims.sub, id)
  assert.equal(tokens.claims.aud, 'app')
  assert.equal(tokens.claims.email, 'ada@example.com')
  assert.equal(tokens.claims.phone_number, PHONE)
  assert.deepEqual(tokens.claims.amr, ['pwd'])
  const replay = await fetch(`${h.base}/token`, form({ grant_type: 'authorization_code', code: tokens.code, redirect_uri: REDIRECT, client_id: 'app', code_verifier: verifier }))
  assert.equal(replay.status, 400, 'an authorization code must be single-use')
})

test('password: wrong password is refused with the same message as an unknown account', async (t) => {
  const h = await harness(t)
  if (!h) return
  await addAccount(h, { email: 'ada@example.com', password: STRONG })
  const { uid } = await startSignIn(h)
  const wrong = await h.go(`/interaction/${uid}/login`, form({ identifier: 'ada@example.com', password: 'nope' }))
  const unknown = await h.go(`/interaction/${uid}/login`, form({ identifier: 'nobody@example.com', password: 'nope' }))
  assert.equal(wrong.status, 401)
  assert.equal(unknown.status, 401)
  const msg = (r: string) => r.match(/role="alert">([^<]+)/)?.[1]
  assert.equal(msg(await wrong.text()), msg(await unknown.text()), 'the form must not reveal who has an account')
})

test('password: 5 wrong tries lock the account for 30 minutes, even with the right password', async (t) => {
  const h = await harness(t)
  if (!h) return
  await addAccount(h, { email: 'ada@example.com', password: STRONG })
  const { uid } = await startSignIn(h)
  for (let i = 0; i < 5; i++) await h.go(`/interaction/${uid}/login`, form({ identifier: 'ada@example.com', password: 'wrong' }))
  const res = await h.go(`/interaction/${uid}/login`, form({ identifier: 'ADA@example.com', password: STRONG }))
  assert.equal(res.status, 429)
  assert.match(await res.text(), /Try again in 30 minutes/)
})

test('password: a disabled account is told so only after the right password', async (t) => {
  const h = await harness(t)
  if (!h) return
  await addAccount(h, { email: 'ada@example.com', password: STRONG, disabled: true })
  const { uid } = await startSignIn(h)
  assert.equal((await h.go(`/interaction/${uid}/login`, form({ identifier: 'ada@example.com', password: 'wrong' }))).status, 401)
  const res = await h.go(`/interaction/${uid}/login`, form({ identifier: 'ada@example.com', password: STRONG }))
  assert.equal(res.status, 403)
  assert.match(await res.text(), /disabled/)
})

// ── Refresh tokens ─────────────────────────────────────────────────────────

test('refresh: tokens rotate, and replaying an old one revokes the whole sign-in', async (t) => {
  const h = await harness(t)
  if (!h) return
  await addAccount(h, { email: 'ada@example.com', password: STRONG })
  // offline_access is only honoured with prompt=consent (OIDC Core 11).
  const { uid, verifier } = await startSignIn(h, { scope: 'openid email offline_access', prompt: 'consent' })
  const tokens = await finishSignIn(h, await h.go(`/interaction/${uid}/login`, form({ identifier: 'ada@example.com', password: STRONG })), verifier)
  assert.ok(tokens.refresh_token, 'no refresh token')
  const refresh = (rt: string) => fetch(`${h.base}/token`, form({ grant_type: 'refresh_token', refresh_token: rt, client_id: 'app' }))
  const first = await refresh(tokens.refresh_token)
  assert.equal(first.status, 200)
  const rotated = (await first.json()).refresh_token
  assert.ok(rotated && rotated !== tokens.refresh_token, 'refresh token must rotate')
  assert.equal((await refresh(tokens.refresh_token)).status, 400, 'old refresh token must be dead')
  assert.equal((await refresh(rotated)).status, 400, 'replay must revoke the newer token too')
})

// ── Sign-in code ────────────────────────────────────────────────────────────

test('code (whatsapp): a new number gets a code, and confirming it creates a verified account', async (t) => {
  const h = await harness(t)
  if (!h) return
  const { uid, verifier } = await startSignIn(h)
  const sent = await h.go(`/interaction/${uid}/code`, form({ identifier: '0801 234 5678' }))
  assert.equal(sent.status, 200)
  assert.equal(h.outbox.at(-1)!.to, PHONE)
  const tokens = await finishSignIn(h, await h.go(`/interaction/${uid}/code/verify`, form({ identifier: PHONE, code: lastCode(h) })), verifier)
  assert.equal(tokens.claims.phone_number, PHONE)
  assert.equal(tokens.claims.phone_number_verified, true)
  assert.deepEqual(tokens.claims.amr, ['otp'])
  const { rows } = await h.db.query('select count(*)::int as n from accounts')
  assert.equal(rows[0].n, 1)
  // Stored keyed: a database copy alone can't brute-force the 6 digits.
  const stored = (await h.db.query('select secret_hash from one_time_codes')).rows[0].secret_hash as Buffer
  const plain = createHash('sha256').update(`${PHONE}:${lastCode(h)}`).digest()
  assert.ok(!stored.equals(plain), 'codes must not be stored as a plain hash')
})

test('code (whatsapp): an existing number signs in to its account; codes are single-use', async (t) => {
  const h = await harness(t)
  if (!h) return
  const id = await addAccount(h, { phone: PHONE })
  const a = await startSignIn(h)
  await h.go(`/interaction/${a.uid}/code`, form({ identifier: PHONE }))
  const code = lastCode(h)
  const tokens = await finishSignIn(h, await h.go(`/interaction/${a.uid}/code/verify`, form({ identifier: PHONE, code })), a.verifier)
  assert.equal(tokens.claims.sub, id)
  // A second device (this browser is now signed in and would skip the form).
  h.go = browser(h.base)
  const b = await startSignIn(h)
  const again = await h.go(`/interaction/${b.uid}/code/verify`, form({ identifier: PHONE, code }))
  assert.equal(again.status, 400)
})

test('code (whatsapp): 5 wrong guesses kill the code, even if the 6th is right', async (t) => {
  const h = await harness(t)
  if (!h) return
  const { uid } = await startSignIn(h)
  await h.go(`/interaction/${uid}/code`, form({ identifier: PHONE }))
  const code = lastCode(h)
  const wrong = code === '000000' ? '111111' : '000000'
  for (let i = 0; i < 5; i++) await h.go(`/interaction/${uid}/code/verify`, form({ identifier: PHONE, code: wrong }))
  const res = await h.go(`/interaction/${uid}/code/verify`, form({ identifier: PHONE, code }))
  assert.equal(res.status, 400)
})

test('code (whatsapp): at most 3 codes per number per 15 minutes', async (t) => {
  const h = await harness(t)
  if (!h) return
  const { uid } = await startSignIn(h)
  for (let i = 0; i < 3; i++) assert.equal((await h.go(`/interaction/${uid}/code`, form({ identifier: PHONE }))).status, 200)
  const res = await h.go(`/interaction/${uid}/code`, form({ identifier: PHONE }))
  assert.equal(res.status, 429)
  assert.equal(h.outbox.length, 3, 'the 4th code must not be sent')
})

test('code (whatsapp): a new code replaces the previous one', async (t) => {
  const h = await harness(t)
  if (!h) return
  const { uid } = await startSignIn(h)
  await h.go(`/interaction/${uid}/code`, form({ identifier: PHONE }))
  const first = lastCode(h)
  await h.go(`/interaction/${uid}/code`, form({ identifier: PHONE }))
  if (first === lastCode(h)) return // 1-in-a-million collision; nothing to test
  assert.equal((await h.go(`/interaction/${uid}/code/verify`, form({ identifier: PHONE, code: first }))).status, 400)
})

test('code (email): a new email gets a code by email and becomes a verified account', async (t) => {
  const h = await harness(t)
  if (!h) return
  const { uid, verifier } = await startSignIn(h)
  const sent = await h.go(`/interaction/${uid}/code`, form({ identifier: 'Ada@Example.com' }))
  assert.equal(sent.status, 200)
  assert.match(await sent.text(), /Check your email/)
  assert.equal(h.outbox.at(-1)!.to, 'ada@example.com')
  const tokens = await finishSignIn(h, await h.go(`/interaction/${uid}/code/verify`, form({ identifier: 'ada@example.com', code: lastCode(h) })), verifier)
  assert.equal(tokens.claims.email, 'ada@example.com')
  assert.equal(tokens.claims.email_verified, true)
  assert.deepEqual(tokens.claims.amr, ['otp'])
})

test('code (email): an unverified squatter loses their password when the real owner confirms a code', async (t) => {
  const h = await harness(t)
  if (!h) return
  const id = await addAccount(h, { email: 'ada@example.com', password: 'Attacker-pass-1', emailVerified: false, phoneVerified: false })
  const { uid, verifier } = await startSignIn(h)
  await h.go(`/interaction/${uid}/code`, form({ identifier: 'ada@example.com' }))
  const tokens = await finishSignIn(h, await h.go(`/interaction/${uid}/code/verify`, form({ identifier: 'ada@example.com', code: lastCode(h) })), verifier)
  assert.equal(tokens.claims.sub, id)
  const { rows } = await h.db.query('select password_hash from accounts where id = $1', [id])
  assert.equal(rows[0].password_hash, null, "the squatter's password must not survive")
})

// ── Sign up ────────────────────────────────────────────────────────────────

test('signup: weak passwords are refused; a good one signs in and emails a working confirm link', async (t) => {
  const h = await harness(t)
  if (!h) return
  const { uid, verifier } = await startSignIn(h)
  const weak = await h.go(`/interaction/${uid}/signup`, form({ email: 'new@example.com', password: 'short' }))
  assert.equal(weak.status, 400)
  const tokens = await finishSignIn(h, await h.go(`/interaction/${uid}/signup`, form({ email: 'New@Example.com', password: STRONG })), verifier)
  assert.equal(tokens.claims.email, 'new@example.com')
  assert.equal(tokens.claims.email_verified, false)
  const link = lastLink(h)
  assert.equal(link.pathname, '/verify-email')
  assert.equal((await h.go(link.href)).status, 200)
  const { rows } = await h.db.query(`select email_verified_at from accounts where email = 'new@example.com'`)
  assert.ok(rows[0].email_verified_at)
  assert.equal((await h.go(link.href)).status, 400, 'links are single-use')
})

test('signup: an email that already has an account is refused', async (t) => {
  const h = await harness(t)
  if (!h) return
  await addAccount(h, { email: 'ada@example.com', password: STRONG })
  const { uid } = await startSignIn(h)
  const res = await h.go(`/interaction/${uid}/signup`, form({ email: 'ada@example.com', password: STRONG }))
  assert.equal(res.status, 409)
})

// ── Forgot password ────────────────────────────────────────────────────────

test('reset by email: same answer for unknown emails; the link sets a password and signs out everywhere', async (t) => {
  const h = await harness(t)
  if (!h) return
  await addAccount(h, { email: 'ada@example.com', password: STRONG, emailVerified: false })
  const { uid } = await startSignIn(h)
  const unknown = await h.go(`/interaction/${uid}/forgot`, form({ identifier: 'nobody@example.com' }))
  assert.equal(h.outbox.length, 0, 'no email for an unknown address')
  const known = await h.go(`/interaction/${uid}/forgot`, form({ identifier: 'ada@example.com' }))
  const ok = (s: string) => s.match(/role="status">([^<]+)/)?.[1]
  assert.equal(ok(await unknown.text()), ok(await known.text()), 'must not reveal who has an account')

  await delivered(h, 1)
  const link = lastLink(h)
  assert.equal((await h.go(link.href)).status, 200)
  const token = link.searchParams.get('token')!
  assert.equal((await h.go('/reset', form({ token, password: 'weak' }))).status, 400)
  assert.equal((await h.go('/reset', form({ token, password: 'New-password-2' }))).status, 200, 'a refused password must not use up the link')
  assert.equal((await h.go('/reset', form({ token, password: 'New-password-3' }))).status, 400, 'links are single-use')

  const s = await startSignIn(h)
  assert.equal((await h.go(`/interaction/${s.uid}/login`, form({ identifier: 'ada@example.com', password: STRONG }))).status, 401, 'old password must stop working')
  await finishSignIn(h, await h.go(`/interaction/${s.uid}/login`, form({ identifier: 'ada@example.com', password: 'New-password-2' })), s.verifier)
  const { rows } = await h.db.query(`select email_verified_at from accounts where email = 'ada@example.com'`)
  assert.ok(rows[0].email_verified_at, 'using an emailed link proves the mailbox')
})

test('reset by phone: WhatsApp code + new password signs in', async (t) => {
  const h = await harness(t)
  if (!h) return
  await addAccount(h, { phone: PHONE, password: STRONG })
  const { uid, verifier } = await startSignIn(h)
  await h.go(`/interaction/${uid}/forgot`, form({ identifier: PHONE }))
  await delivered(h, 1)
  const code = lastCode(h)
  assert.equal((await h.go(`/interaction/${uid}/forgot/phone`, form({ phone: PHONE, code, password: 'weak' }))).status, 400)
  const tokens = await finishSignIn(h, await h.go(`/interaction/${uid}/forgot/phone`, form({ phone: PHONE, code, password: 'New-password-2' })), verifier)
  assert.equal(tokens.claims.phone_number, PHONE)
})

test('reset by phone: a known and an unknown number get the same answer, even with the send limit used up', async (t) => {
  const h = await harness(t)
  if (!h) return
  await addAccount(h, { phone: PHONE, password: STRONG })
  const { uid } = await startSignIn(h)
  // Use up the known number's code limit (3 per 15 min) via sign-in codes.
  for (let i = 0; i < 3; i++) await h.go(`/interaction/${uid}/code`, form({ identifier: PHONE }))
  const known = await h.go(`/interaction/${uid}/forgot`, form({ identifier: PHONE }))
  const unknown = await h.go(`/interaction/${uid}/forgot`, form({ identifier: '+2348099999999' }))
  assert.equal(known.status, unknown.status)
  const strip = (s: string) => s.replace(/\+234\d+/g, 'PHONE')
  assert.equal(strip(await known.text()), strip(await unknown.text()), 'the reply must not reveal who has an account')
})

// ── Google ─────────────────────────────────────────────────────────────────

test('google: a new person gets an account; next time Google `sub` finds it', async (t) => {
  const h = await harness(t)
  if (!h) return
  const a = await startSignIn(h)
  const first = await finishSignIn(h, await h.go(`/interaction/${a.uid}/google`), a.verifier)
  assert.equal(first.claims.email, 'ada@gmail.com')
  assert.equal(first.claims.email_verified, true)
  assert.deepEqual(first.claims.amr, ['google'])
  h.google.user.email = 'ada.renamed@gmail.com' // emails change; `sub` doesn't
  h.go = browser(h.base) // another device, so Eigen asks again
  const b = await startSignIn(h)
  const second = await finishSignIn(h, await h.go(`/interaction/${b.uid}/google`), b.verifier)
  assert.equal(second.claims.sub, first.claims.sub)
})

test('google: a verified email links to the existing account (MarketX users)', async (t) => {
  const h = await harness(t)
  if (!h) return
  const id = await addAccount(h, { email: 'ada@gmail.com', password: STRONG })
  const { uid, verifier } = await startSignIn(h)
  const tokens = await finishSignIn(h, await h.go(`/interaction/${uid}/google`), verifier)
  assert.equal(tokens.claims.sub, id)
  const { rows } = await h.db.query(`select subject from identities where account_id = $1`, [id])
  assert.equal(rows[0].subject, 'google-sub-1')
})

test('google: pre-account hijacking is defused (unverified squatter loses their password)', async (t) => {
  const h = await harness(t)
  if (!h) return
  // An attacker registered the victim's email with their own password, never verified.
  const id = await addAccount(h, { email: 'ada@gmail.com', password: 'Attacker-pass-1', emailVerified: false, phoneVerified: false })
  const { uid, verifier } = await startSignIn(h)
  await finishSignIn(h, await h.go(`/interaction/${uid}/google`), verifier)
  h.go = browser(h.base) // the attacker's own browser
  const s = await startSignIn(h)
  const attacker = await h.go(`/interaction/${s.uid}/login`, form({ identifier: 'ada@gmail.com', password: 'Attacker-pass-1' }))
  assert.equal(attacker.status, 401, "the squatter's password must not open the victim's account")
  const { rows } = await h.db.query(`select password_hash, email_verified_at from accounts where id = $1`, [id])
  assert.equal(rows[0].password_hash, null)
  assert.ok(rows[0].email_verified_at)
})

test('google: an unverified Google email is never linked', async (t) => {
  const h = await harness(t)
  if (!h) return
  await addAccount(h, { email: 'ada@gmail.com', password: STRONG })
  h.google.user.email_verified = false
  const { uid } = await startSignIn(h)
  const res = await h.go(`/interaction/${uid}/google`)
  assert.equal(res.status, 400)
  assert.match(await res.text(), /no verified email/)
})

// ── Account page ───────────────────────────────────────────────────────────

test('account: signed in, the home page shows the account and can change the password', async (t) => {
  const h = await harness(t)
  if (!h) return
  await addAccount(h, { email: 'ada@example.com', password: STRONG })
  assert.match(await (await h.go('/')).text(), /To sign in, open the app/)
  const { uid, verifier } = await startSignIn(h)
  await finishSignIn(h, await h.go(`/interaction/${uid}/login`, form({ identifier: 'ada@example.com', password: STRONG })), verifier)
  assert.match(await (await h.go('/')).text(), /ada@example\.com/)
  assert.equal((await h.go('/account/password', form({ current: 'wrong', password: 'New-password-2' }))).status, 401)
  assert.equal((await h.go('/account/password', form({ current: STRONG, password: 'New-password-2' }))).status, 200)
  assert.match(await (await h.go('/')).text(), /To sign in, open the app/, 'changing the password signs this device out too')
})

test('logout: the sign-out page is ours and signs the browser out', async (t) => {
  const h = await harness(t)
  if (!h) return
  await addAccount(h, { email: 'ada@example.com', password: STRONG })
  const { uid, verifier } = await startSignIn(h)
  await finishSignIn(h, await h.go(`/interaction/${uid}/login`, form({ identifier: 'ada@example.com', password: STRONG })), verifier)
  const page = await h.go('/session/end')
  const html = await page.text()
  assert.match(html, /Sign out\?/)
  const action = html.match(/action="([^"]+)"/)![1]
  const xsrf = html.match(/name="xsrf" value="([^"]+)"/)![1]
  const done = await h.go(action, form({ xsrf, logout: 'yes' }))
  assert.match(await done.text(), /You are signed out/)
  assert.match(await (await h.go('/')).text(), /To sign in, open the app/)
})

test('logout from an app: client_id + registered return address, no ID token, lands back in the app signed out', async (t) => {
  const h = await harness(t)
  if (!h) return
  await addAccount(h, { email: 'ada@example.com', password: STRONG })
  const { uid, verifier } = await startSignIn(h)
  await finishSignIn(h, await h.go(`/interaction/${uid}/login`, form({ identifier: 'ada@example.com', password: STRONG })), verifier)
  // What MarketX sends (openid-client buildEndSessionUrl): client_id + post_logout_redirect_uri.
  const page = await h.go('/session/end?client_id=app&post_logout_redirect_uri=' + encodeURIComponent(REDIRECT + '/signed-out'))
  const html = await page.text()
  assert.match(html, /Sign out\?/)
  const action = html.match(/action="([^"]+)"/)![1]
  const xsrf = html.match(/name="xsrf" value="([^"]+)"/)![1]
  const done = await h.go(action, form({ xsrf, logout: 'yes' }))
  assert.equal(done.headers.get('location'), REDIRECT + '/signed-out', 'back to the app')
  assert.match(await (await h.go('/')).text(), /To sign in, open the app/, 'Eigen session ended')
  // An address the app never registered is refused, so sign-out can't be used to bounce people elsewhere.
  const evil = await h.go('/session/end?client_id=app&post_logout_redirect_uri=' + encodeURIComponent('https://evil.example/'))
  assert.equal(evil.status, 400)
})

test('mobile app: browser step in the app, code redeemed by its server exactly as MarketX does', async (t) => {
  const h = await harness(t)
  if (!h) return
  const client = await import('openid-client')
  const id = await addAccount(h, { email: 'ada@example.com', password: STRONG })

  /** The app (flutter_appauth): PKCE + state + nonce, prompt=login, system browser. Returns what it posts to MarketX. */
  const appSignIn = async () => {
    const verifier = client.randomPKCECodeVerifier()
    const nonce = client.randomNonce()
    const state = client.randomState()
    const params = new URLSearchParams({
      client_id: 'native', response_type: 'code', redirect_uri: NATIVE, scope: 'openid email phone', state, nonce, prompt: 'login',
      code_challenge: await client.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
    })
    const uid = await uidOf(await h.go(`/auth?${params}`))
    const back = new URL((await h.go(`/interaction/${uid}/login`, form({ identifier: 'ada@example.com', password: STRONG }))).headers.get('location')!)
    assert.equal(back.protocol + back.pathname, NATIVE)
    assert.equal(back.searchParams.get('state'), state, 'state comes back for the app to check')
    return { code: back.searchParams.get('code')!, verifier, nonce }
  }

  // MarketX (server/utils/auth/eigen.ts eigenNativeExchange): only code, verifier and nonce arrive.
  const config = new client.Configuration(
    { issuer: EIGEN, token_endpoint: `${h.base}/token`, jwks_uri: `${h.base}/jwks`, authorization_response_iss_parameter_supported: true, id_token_signing_alg_values_supported: ['ES256'] },
    'native', undefined, client.ClientSecretBasic('native-secret'),
  )
  client.allowInsecureRequests(config)
  const exchange = ({ code, verifier, nonce }: { code: string; verifier: string; nonce: string }) => {
    const current = new URL(NATIVE)
    current.searchParams.set('code', code)
    current.searchParams.set('iss', config.serverMetadata().issuer)
    return client.authorizationCodeGrant(config, current, { pkceCodeVerifier: verifier, expectedState: client.skipStateCheck, expectedNonce: nonce, idTokenExpected: true })
  }

  const ok = await appSignIn()
  const tokens = await exchange(ok)
  assert.equal(tokens.claims()!.sub, id)
  assert.equal(tokens.claims()!.email, 'ada@example.com')
  await assert.rejects(exchange(ok), 'a code works once')
  await assert.rejects(exchange({ ...(await appSignIn()), verifier: client.randomPKCECodeVerifier() }), 'a stolen code without the verifier is useless')
  await assert.rejects(exchange({ ...(await appSignIn()), nonce: client.randomNonce() }), 'an ID token for another sign-in is refused')
})

test('switch account: signed in as A on this browser, signing in as B ends A and lands B in the app', async (t) => {
  const h = await harness(t)
  if (!h) return
  await addAccount(h, { email: 'a@example.com', password: STRONG })
  const b = await addAccount(h, { email: 'b@example.com', password: STRONG })
  const first = await startSignIn(h)
  await finishSignIn(h, await h.go(`/interaction/${first.uid}/login`, form({ identifier: 'a@example.com', password: STRONG })), first.verifier)

  // The app always asks (prompt=login); a different person signs in.
  const second = await startSignIn(h, { prompt: 'login' })
  const page = await h.go(`/interaction/${second.uid}/login`, form({ identifier: 'b@example.com', password: STRONG }))
  const html = await page.text()
  // oidc-provider ends A's session with a self-submitting form. Its one script
  // must be allowed by our CSP, or the page sits blank (the 2026-12-26 hang).
  const script = html.match(/<script>([\s\S]*?)<\/script>/)![1]
  const sha = createHash('sha256').update(script).digest('base64')
  const scriptSrc = (page.headers.get('content-security-policy') ?? '').split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src'))
  assert.ok(scriptSrc?.includes(`'sha256-${sha}'`), `script blocked by CSP: ${scriptSrc}`)
  assert.doesNotMatch(scriptSrc!, /unsafe-inline|'self'/, 'no other script may run')

  // What the browser's script does: submit the form.
  const action = html.match(/action="([^"]+)"/)![1]
  const fields = Object.fromEntries([...html.matchAll(/name="(\w+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]))
  const res = await h.go(new URL(action).pathname, form(fields))
  const tokens = await finishSignIn(h, res, second.verifier)
  assert.equal(tokens.claims.sub, b)
})

test('pages without the account switch allow no script at all', async (t) => {
  const h = await harness(t)
  if (!h) return
  const { page } = await startSignIn(h)
  const scriptSrc = (page.headers.get('content-security-policy') ?? '').split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src'))
  assert.equal(scriptSrc, "script-src 'report-sample'")
})
