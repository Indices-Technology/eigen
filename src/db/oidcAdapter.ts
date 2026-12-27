import type { Adapter, AdapterPayload } from 'oidc-provider'
import type pg from 'pg'

/**
 * oidc-provider's storage, backed by the oidc_payloads table (migration 002).
 *
 * The library creates one adapter per kind of record ("Session",
 * "AuthorizationCode", ...) and only ever calls these seven methods. Every
 * value it passes comes, in the end, from a browser or an app, so every
 * query uses $n parameters.
 */
export function pgAdapter(db: Pick<pg.Pool, 'query'>) {
  return class PgAdapter implements Adapter {
    private kind: string
    constructor(kind: string) {
      this.kind = kind
    }

    async upsert(id: string, payload: AdapterPayload, expiresIn: number) {
      await db.query(
        `insert into oidc_payloads (kind, id, payload, grant_id, uid, user_code, expires_at)
         values ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7))
         on conflict (kind, id) do update set
           payload = excluded.payload, grant_id = excluded.grant_id, uid = excluded.uid,
           user_code = excluded.user_code, expires_at = excluded.expires_at`,
        [
          this.kind, id, payload, payload.grantId ?? null,
          // Only Sessions are looked up by uid; the unique index assumes that.
          this.kind === 'Session' ? (payload.uid ?? null) : null,
          payload.userCode ?? null,
          // null expiresIn -> null expires_at (never expires on its own)
          expiresIn ?? null,
        ],
      )
    }

    async find(id: string) {
      return this.one('id = $2', id)
    }

    async findByUid(uid: string) {
      return this.one('uid = $2', uid)
    }

    async findByUserCode(userCode: string) {
      return this.one('user_code = $2', userCode)
    }

    async consume(id: string) {
      await db.query(
        'update oidc_payloads set consumed_at = now() where kind = $1 and id = $2',
        [this.kind, id],
      )
    }

    async destroy(id: string) {
      await db.query('delete from oidc_payloads where kind = $1 and id = $2', [this.kind, id])
    }

    async revokeByGrantId(grantId: string) {
      // This kind only. The library calls this once per token kind (access,
      // refresh, code...) and destroys the Grant itself. Deleting across kinds
      // also wiped the Interaction of a sign-in in progress, so signing in as a
      // different account over an existing session failed (2026-12-26).
      await db.query('delete from oidc_payloads where kind = $1 and grant_id = $2', [this.kind, grantId])
    }

    /** One unexpired record, with `consumed` set the way the library expects. */
    private async one(where: string, value: string): Promise<AdapterPayload | undefined> {
      const { rows } = await db.query(
        `select payload, extract(epoch from consumed_at)::int as consumed
         from oidc_payloads
         where kind = $1 and ${where} and (expires_at is null or expires_at > now())`,
        [this.kind, value],
      )
      if (!rows[0]) return undefined
      // The library checks payload.consumed (epoch seconds) to spot replayed codes.
      return rows[0].consumed ? { ...rows[0].payload, consumed: rows[0].consumed } : rows[0].payload
    }
  }
}
