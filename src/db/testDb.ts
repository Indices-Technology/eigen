import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import pg from 'pg'

/**
 * A connection to TEST_DATABASE_URL inside a throwaway schema, dropped after
 * the test. Each test sees an empty database without needing its own.
 * Returns null (and skips the test) when TEST_DATABASE_URL is unset.
 * Needs a direct connection: a transaction-mode pooler (Neon's -pooler host)
 * can run the next statement on a server connection that never saw the SET.
 */
export async function testSchema(t: TestContext) {
  const url = process.env.TEST_DATABASE_URL
  if (!url) {
    t.skip('TEST_DATABASE_URL not set')
    return null
  }
  const schema = `t_${randomUUID().replaceAll('-', '')}`
  const connect = async () => {
    const c = new pg.Client({ connectionString: url })
    await c.connect()
    await c.query(`set search_path to ${schema}`)
    return c
  }
  const admin = await connect()
  await admin.query(`create schema ${schema}`)
  const extra: pg.Client[] = []
  t.after(async () => {
    await Promise.all(extra.map((c) => c.end()))
    await admin.query(`drop schema ${schema} cascade`)
    await admin.end()
  })
  return {
    client: admin,
    /** Another connection on the same schema, for concurrency tests. */
    async another() {
      const c = await connect()
      extra.push(c)
      return c
    },
  }
}
