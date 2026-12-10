import type { Db } from './accounts.ts'

export interface AuditContext {
  ip?: string
  userAgent?: string
}

/**
 * Records a security event (migration 003). Never throws: a failed audit
 * write must not turn a sign-in into an error. Never pass secrets here.
 */
export async function audit(
  db: Db | undefined,
  event: string,
  ctx: AuditContext,
  { accountId, identifier, detail }: { accountId?: string | null; identifier?: string; detail?: string } = {},
) {
  if (!db) return
  await db
    .query(
      `insert into audit_events (event, account_id, identifier, ip, user_agent, detail) values ($1, $2, $3, $4, $5, $6)`,
      [event, accountId ?? null, identifier?.slice(0, 254) ?? null, ctx.ip ?? null, ctx.userAgent?.slice(0, 300) ?? null, detail ?? null],
    )
    .catch((err) => console.error('[audit] write failed:', err.message))
}
