import type { Db } from './accounts.ts'

/**
 * Deletes rows nothing will ever read again. Expired rows are already
 * ignored by every lookup; this only keeps the tables small.
 * Audit events are kept for a year (support and incident timelines).
 */
export async function cleanup(db: Db) {
  await db.query(`delete from oidc_payloads where expires_at < now() - interval '1 day'`)
  await db.query(`delete from one_time_codes where expires_at < now() - interval '1 day'`)
  await db.query(
    `delete from rate_limits where window_start < now() - interval '1 day'
       and (locked_until is null or locked_until < now())`,
  )
  await db.query(`delete from audit_events where created_at < now() - interval '365 days'`)
}
