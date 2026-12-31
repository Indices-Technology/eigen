import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { createApp } from './app.ts'
import type { Db } from './accounts.ts'
import { generateSigningKey } from './keygen.ts'

const id = '11111111-2222-4333-8444-555555555555'
const clients = [{ client_id: 'marketx-web', client_secret: 's3cret', redirect_uris: ['https://x.test/cb'] }]
const basic = (u: string, p: string) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64')

async function start(t: { after: (fn: () => void) => void }) {
  const sql: string[] = []
  const db = {
    query: async (text: string, params?: unknown[]) => {
      sql.push(text)
      const hit = /delete from accounts/.test(text) && params?.[0] === id
      return { rows: [], rowCount: hit ? 1 : 0 }
    },
  } as unknown as Db
  const server = createApp({ issuer: 'http://localhost:4200', jwks: { keys: [generateSigningKey()] }, db, clients }).listen(0)
  t.after(() => server.close())
  return { url: `http://localhost:${(server.address() as AddressInfo).port}/accounts/`, sql }
}

test('a registered app deletes an account and signs it out everywhere', async (t) => {
  const { url, sql } = await start(t)
  const res = await fetch(url + id, { method: 'DELETE', headers: { authorization: basic('marketx-web', 's3cret') } })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { deleted: true })
  assert.ok(sql.some((q) => q.includes('oidc_payloads')), 'sessions not ended')
  assert.ok(sql.some((q) => q.includes('audit_events')), 'not audited')
})

test('deleting again is safe and says nothing was there', async (t) => {
  const { url } = await start(t)
  const other = '99999999-2222-4333-8444-555555555555'
  const res = await fetch(url + other, { method: 'DELETE', headers: { authorization: basic('marketx-web', 's3cret') } })
  assert.deepEqual(await res.json(), { deleted: false })
})

test('no or wrong client credentials delete nothing', async (t) => {
  const { url, sql } = await start(t)
  for (const authorization of [undefined, basic('marketx-web', 'wrong'), basic('nobody', 's3cret')]) {
    const res = await fetch(url + id, { method: 'DELETE', headers: authorization ? { authorization } : {} })
    assert.equal(res.status, 401)
  }
  assert.equal(sql.length, 0)
})
