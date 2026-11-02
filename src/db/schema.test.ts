import { test } from 'node:test'
import assert from 'node:assert/strict'
import { testSchema } from './testDb.ts'
import { readFile } from 'node:fs/promises'
import { listMigrations, MIGRATIONS_DIR } from './migrate.ts'
import { join } from 'node:path'

// The constraints in 001_accounts.sql are security rules, so they get tests.
// Applies the SQL directly (not via migrate()) so these pass before the
// YOUR TASK is done.

async function freshDb(t: any) {
  const db = await testSchema(t)
  if (!db) return null
  for (const f of await listMigrations()) {
    await db.client.query(await readFile(join(MIGRATIONS_DIR, f), 'utf8'))
  }
  return db.client
}

const insertAccount = (c: any, cols: Record<string, unknown>) =>
  c.query(
    `insert into accounts (${Object.keys(cols).join(', ')})
     values (${Object.keys(cols).map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
    Object.values(cols),
  )

test('an account needs an email or a phone', async (t) => {
  const c = await freshDb(t)
  if (!c) return
  await assert.rejects(insertAccount(c, { password_hash: 'x' }), /accounts_contactable/)
  await insertAccount(c, { phone: '+2348012345678' })
  await insertAccount(c, { email: 'a@b.co' })
})

test('emails are stored lowercased and unique', async (t) => {
  const c = await freshDb(t)
  if (!c) return
  await assert.rejects(insertAccount(c, { email: 'Ada@B.co' }), /check/)
  await insertAccount(c, { email: 'ada@b.co' })
  await assert.rejects(insertAccount(c, { email: 'ada@b.co' }), /unique/)
})

test('phones must look like E.164', async (t) => {
  const c = await freshDb(t)
  if (!c) return
  for (const bad of ['08012345678', '+0123456789', '+234 801 234 5678']) {
    await assert.rejects(insertAccount(c, { phone: bad }), /check/, bad)
  }
})

test('one Google account links to exactly one Eigen account', async (t) => {
  const c = await freshDb(t)
  if (!c) return
  const a = (await insertAccount(c, { email: 'a@b.co' })).rows[0].id
  const b = (await insertAccount(c, { email: 'b@b.co' })).rows[0].id
  const link = (account: string) =>
    c.query(`insert into identities (account_id, provider, subject) values ($1, 'google', '1234')`, [account])
  await link(a)
  await assert.rejects(link(b), /unique/)
})

test('unknown providers are refused', async (t) => {
  const c = await freshDb(t)
  if (!c) return
  const a = (await insertAccount(c, { email: 'a@b.co' })).rows[0].id
  await assert.rejects(
    c.query(`insert into identities (account_id, provider, subject) values ($1, 'facebook', '1')`, [a]),
    /check/,
  )
})

test('deleting an account removes its identities', async (t) => {
  const c = await freshDb(t)
  if (!c) return
  const a = (await insertAccount(c, { email: 'a@b.co' })).rows[0].id
  await c.query(`insert into identities (account_id, provider, subject) values ($1, 'google', '1')`, [a])
  await c.query(`delete from accounts where id = $1`, [a])
  assert.equal((await c.query('select count(*)::int n from identities')).rows[0].n, 0)
})
