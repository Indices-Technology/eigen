import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listMigrations, migrate } from './migrate.ts'
import { testSchema } from './testDb.ts'

// The spec for the migrate() YOUR TASK. Each test runs in an empty schema.

async function fixtureDir(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), 'eigen-mig-'))
  for (const [name, sql] of Object.entries(files)) await writeFile(join(dir, name), sql)
  return dir
}

const tableExists = async (c: any, name: string) =>
  (await c.query(`select to_regclass($1) is not null as ok`, [name])).rows[0].ok

test('lists only .sql files, in lexical order', async () => {
  const dir = await fixtureDir({ '010_c.sql': '', '002_b.sql': '', '001_a.sql': '', 'notes.md': '' })
  assert.deepEqual(await listMigrations(dir), ['001_a.sql', '002_b.sql', '010_c.sql'])
})

test('applies the real migrations to an empty database', async (t) => {
  const db = await testSchema(t)
  if (!db) return
  assert.deepEqual(await migrate(db.client), ['001_accounts.sql', '002_oidc_store.sql', '003_auth.sql'])
  for (const table of ['accounts', 'identities', 'oidc_payloads', 'one_time_codes', 'rate_limits', 'audit_events']) {
    assert.ok(await tableExists(db.client, table), `${table} missing`)
  }
})

test('a second run applies nothing', async (t) => {
  const db = await testSchema(t)
  if (!db) return
  await migrate(db.client)
  assert.deepEqual(await migrate(db.client), [])
})

test('a file added later is applied alone', async (t) => {
  const db = await testSchema(t)
  if (!db) return
  const dir = await fixtureDir({ '001_a.sql': 'create table a (id int);' })
  await migrate(db.client, dir)
  await writeFile(join(dir, '002_b.sql'), 'create table b (id int);')
  assert.deepEqual(await migrate(db.client, dir), ['002_b.sql'])
})

test('a failing file is rolled back, not recorded, and stops the run', async (t) => {
  const db = await testSchema(t)
  if (!db) return
  const dir = await fixtureDir({
    '001_ok.sql': 'create table ok (id int);',
    '002_bad.sql': 'create table half (id int); select 1/0;',
    '003_later.sql': 'create table later (id int);',
  })
  await assert.rejects(migrate(db.client, dir))

  assert.ok(await tableExists(db.client, 'ok'), '001 should have committed')
  assert.ok(!(await tableExists(db.client, 'half')), '002 must leave nothing behind')
  assert.ok(!(await tableExists(db.client, 'later')), 'must not continue past a failure')
  const { rows } = await db.client.query('select name from schema_migrations order by name')
  assert.deepEqual(rows.map((r) => r.name), ['001_ok.sql'])

  // Fixed file: the rerun picks up exactly where it stopped.
  await writeFile(join(dir, '002_bad.sql'), 'create table half (id int);')
  assert.deepEqual(await migrate(db.client, dir), ['002_bad.sql', '003_later.sql'])
})

test('an applied file that was edited is refused; line endings alone are not an edit', async (t) => {
  const db = await testSchema(t)
  if (!db) return
  const dir = await fixtureDir({ '001_a.sql': 'create table a (id int);\n' })
  await migrate(db.client, dir)

  // Same file checked out on Windows (CRLF): not an edit.
  await writeFile(join(dir, '001_a.sql'), 'create table a (id int);\r\n')
  assert.deepEqual(await migrate(db.client, dir), [])

  await writeFile(join(dir, '001_a.sql'), 'create table a (id bigint);\n')
  await assert.rejects(migrate(db.client, dir), /001_a\.sql was edited/)
})

test('two instances migrating at once apply each file exactly once', async (t) => {
  const db = await testSchema(t)
  if (!db) return
  // pg_sleep widens the race window: without a lock both see the file pending.
  const dir = await fixtureDir({
    '001_slow.sql': 'select pg_sleep(0.3); create table slow (id int);',
    '002_next.sql': 'create table next (id int);',
  })
  // Connect first: `[migrate(...), migrate(await ...)]` would start the first
  // call before the second connection exists, and an early rejection would
  // go unhandled while we wait.
  const other = await db.another()
  const [a, b] = await Promise.all([migrate(db.client, dir), migrate(other, dir)])
  assert.deepEqual([...a, ...b].sort(), ['001_slow.sql', '002_next.sql'])
})
