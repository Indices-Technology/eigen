import { test } from 'node:test'
import assert from 'node:assert/strict'
import { migrate } from './migrate.ts'
import { pgAdapter } from './oidcAdapter.ts'
import { testSchema } from './testDb.ts'

async function setup(t: Parameters<typeof testSchema>[0]) {
  const db = await testSchema(t)
  if (!db) return null
  await migrate(db.client)
  const Adapter = pgAdapter(db.client)
  return { db, code: new Adapter('AuthorizationCode'), session: new Adapter('Session') }
}

test('stores and finds a record, per kind', async (t) => {
  const s = await setup(t)
  if (!s) return
  await s.code.upsert('c1', { grantId: 'g1', scope: 'openid' }, 60)
  assert.deepEqual(await s.code.find('c1'), { grantId: 'g1', scope: 'openid' })
  assert.equal(await s.session.find('c1'), undefined, 'kinds must not see each other')
})

test('upsert replaces the payload', async (t) => {
  const s = await setup(t)
  if (!s) return
  await s.session.upsert('s1', { uid: 'u1', accountId: 'a' }, 60)
  await s.session.upsert('s1', { uid: 'u1', accountId: 'b' }, 60)
  assert.equal((await s.session.find('s1'))?.accountId, 'b')
})

test('an expired record is not found', async (t) => {
  const s = await setup(t)
  if (!s) return
  await s.code.upsert('old', { grantId: 'g' }, -1)
  assert.equal(await s.code.find('old'), undefined)
})

test('sessions are found by uid', async (t) => {
  const s = await setup(t)
  if (!s) return
  await s.session.upsert('s1', { uid: 'cookie-uid' }, 60)
  assert.equal((await s.session.findByUid('cookie-uid'))?.uid, 'cookie-uid')
  assert.equal(await s.session.findByUid('nope'), undefined)
})

test('a consumed code reports when it was consumed', async (t) => {
  const s = await setup(t)
  if (!s) return
  await s.code.upsert('c1', { grantId: 'g' }, 60)
  assert.equal((await s.code.find('c1'))?.consumed, undefined)
  await s.code.consume('c1')
  const consumed = (await s.code.find('c1'))?.consumed
  assert.ok(typeof consumed === 'number' && Math.abs(consumed - Date.now() / 1000) < 60)
})

test('destroy removes one record', async (t) => {
  const s = await setup(t)
  if (!s) return
  await s.code.upsert('c1', {}, 60)
  await s.code.destroy('c1')
  assert.equal(await s.code.find('c1'), undefined)
})

test('revokeByGrantId removes that grant for its own kind only', async (t) => {
  const s = await setup(t)
  if (!s) return
  const Adapter = pgAdapter(s.db.client)
  const access = new Adapter('AccessToken')
  const interaction = new Adapter('Interaction')
  await s.code.upsert('c1', { grantId: 'g1' }, 60)
  await access.upsert('a1', { grantId: 'g1' }, 60)
  await access.upsert('a2', { grantId: 'g2' }, 60)
  await interaction.upsert('i1', { grantId: 'g1' }, 60)
  await access.revokeByGrantId('g1')
  assert.equal(await access.find('a1'), undefined)
  assert.ok(await access.find('a2'), 'another grant must survive')
  // The library revokes each token kind itself; a sign-in in progress must survive.
  assert.ok(await interaction.find('i1'), 'Interaction must survive')
  assert.ok(await s.code.find('c1'), 'codes are revoked by their own call')
})

test('hostile ids are data, not SQL', async (t) => {
  const s = await setup(t)
  if (!s) return
  await s.code.upsert('c1', {}, 60)
  assert.equal(await s.code.find("x' or '1'='1"), undefined)
  await s.code.destroy("x' or '1'='1")
  assert.ok(await s.code.find('c1'))
})
