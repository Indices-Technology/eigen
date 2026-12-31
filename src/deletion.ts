import { timingSafeEqual } from 'node:crypto'
import express from 'express'
import { signOutEverywhere } from './accounts.ts'
import { audit } from './audit.ts'
import type { EigenConfig } from './config.ts'
import { auditCtx } from './interactions.ts'

/**
 * DELETE /accounts/:id: an app deletes a person's Indices Account when they
 * delete their account in it (App Store 5.1.1(v): deleting in MarketX must
 * stop the same login from getting back in).
 *
 * The caller proves it is a registered app with its own client id + secret
 * (HTTP Basic, as at /token), so there is no extra secret to manage.
 * ponytail: any registered client may delete any account; fine while every
 * client is ours (MarketX, Posta). Scope it per client before a third-party app.
 *
 * Idempotent: an id with no account answers { deleted: false }, so a retry
 * after a half-finished delete is safe.
 */
export function deletionRoutes(config: EigenConfig) {
  const router = express.Router()
  router.delete('/accounts/:id', async (req, res, next) => {
    try {
      const client = callingClient(req.get('authorization'), config.clients)
      if (!client) return void res.status(401).set('WWW-Authenticate', 'Basic').json({ error: 'invalid_client' })
      const db = config.db
      if (!db) return void res.status(503).json({ error: 'no_database' })
      const id = req.params.id
      if (!UUID.test(id)) return void res.json({ deleted: false })

      await signOutEverywhere(db, id)
      // identities and one_time_codes go with it (on delete cascade);
      // audit_events keep their rows with account_id set null.
      const { rowCount } = await db.query('delete from accounts where id = $1', [id])
      const deleted = (rowCount ?? 0) > 0
      // account_id would point at a row that is gone, so the id goes in identifier.
      if (deleted) await audit(db, 'account_deleted', auditCtx(req), { identifier: id, detail: `by ${client}` })
      res.json({ deleted })
    } catch (err) {
      next(err)
    }
  })
  return router
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The registered client these Basic credentials belong to, or null. */
export function callingClient(header: string | undefined, clients: EigenConfig['clients'] = []): string | null {
  const m = /^Basic\s+(.+)$/i.exec(header ?? '')
  if (!m) return null
  const raw = Buffer.from(m[1]!, 'base64').toString()
  const i = raw.indexOf(':')
  if (i < 1) return null
  let id: string, secret: string
  try {
    // RFC 6749 2.3.1: both halves are form-encoded before base64.
    id = decodeURIComponent(raw.slice(0, i))
    secret = decodeURIComponent(raw.slice(i + 1))
  } catch {
    return null
  }
  const c = clients.find((x) => x.client_id === id)
  if (typeof c?.client_secret !== 'string' || !c.client_secret) return null
  const a = Buffer.from(secret)
  const b = Buffer.from(c.client_secret)
  return a.length === b.length && timingSafeEqual(a, b) ? id : null
}
