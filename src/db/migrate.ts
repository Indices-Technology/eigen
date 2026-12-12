import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

/**
 * Applies the numbered .sql files in migrations/ that this database has not
 * seen yet. ADR-0002.
 *
 *   npm run migrate        (uses DIRECT_DATABASE_URL, else DATABASE_URL; must be the direct host, not -pooler)
 */

export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url))

/**
 * Advisory lock key. Any fixed number works; every instance of Eigen must use
 * the same one so they queue behind each other. 4200 is Eigen's port.
 */
const MIGRATION_LOCK = 4200_0001

/** Migration file names in the order they must run. */
export async function listMigrations(dir = MIGRATIONS_DIR): Promise<string[]> {
  return (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()
}

/**
 * Fingerprint of a migration file. Line endings are normalized first: git's
 * autocrlf gives Windows checkouts CRLF and Linux (Railway) LF, and the same
 * file must hash the same on both.
 */
export function checksum(sql: string): string {
  return createHash('sha256').update(sql.replaceAll('\r\n', '\n')).digest('hex')
}

/**
 * Runs `work` inside BEGIN/COMMIT while holding the migration lock. Any error
 * rolls back everything `work` did (Postgres DDL is transactional) and is
 * rethrown. The lock is transaction-scoped, so COMMIT or ROLLBACK releases it;
 * nothing can leak it, even behind a transaction-mode pooler.
 */
async function lockedTransaction<T>(client: pg.ClientBase, work: () => Promise<T>): Promise<T> {
  await client.query('begin')
  try {
    await client.query('select pg_advisory_xact_lock($1)', [MIGRATION_LOCK])
    const result = await work()
    await client.query('commit')
    return result
  } catch (err) {
    // If the connection itself died, rollback fails too; report the original error.
    await client.query('rollback').catch(() => {})
    throw err
  }
}

/** Applies every pending migration, in order, and returns the names applied. */
export async function migrate(client: pg.ClientBase, dir = MIGRATIONS_DIR): Promise<string[]> {
  // Locked too: two concurrent `create table if not exists` can both see
  // "not exists", and the loser fails on pg_type_typname_nsp_index.
  await lockedTransaction(client, () =>
    client.query(`create table if not exists schema_migrations (
      name text primary key,
      checksum text not null,
      applied_at timestamptz not null default now()
    )`),
  )

  const applied: string[] = []
  for (const name of await listMigrations(dir)) {
    const sql = await readFile(join(dir, name), 'utf8')
    const sum = checksum(sql)
    const ran = await lockedTransaction(client, async () => {
      // Checked AFTER taking the lock: another instance may have applied this
      // file while we waited.
      const done = await client.query('select checksum from schema_migrations where name = $1', [name])
      if (done.rowCount) {
        // An applied file never changes: the database would no longer match the repo.
        if (done.rows[0].checksum !== sum) {
          throw new Error(`${name} was edited after it was applied. Revert it and add a new migration instead.`)
        }
        return false
      }
      await client.query(sql)
      // Same transaction as the SQL: the file and its record commit together or not at all.
      await client.query('insert into schema_migrations (name, checksum) values ($1, $2)', [name, sum])
      return true
    })
    if (ran) applied.push(name)
  }
  return applied
}

if (import.meta.main) {
  const client = new pg.Client({ connectionString: process.env.DIRECT_DATABASE_URL ?? process.env.DATABASE_URL })
  await client.connect()
  try {
    const applied = await migrate(client)
    console.log(applied.length ? `applied: ${applied.join(', ')}` : 'up to date')
  } finally {
    await client.end()
  }
}
