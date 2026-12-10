import express, { type Request, type Response } from 'express'
import type Provider from 'oidc-provider'
import argon2 from 'argon2'
import { markVerified, passwordProblem, setPassword, signOutEverywhere } from './accounts.ts'
import { audit } from './audit.ts'
import { readLink } from './codes.ts'
import type { EigenConfig } from './config.ts'
import { auditCtx } from './interactions.ts'
import * as pages from './pages.ts'
import { LIMITS, hit, waitMessage } from './rateLimit.ts'

/**
 * Pages outside a sign-in flow: the account home at /, emailed links
 * (/reset, /verify-email), and account changes for whoever is signed in to
 * Eigen in this browser.
 */
export function accountRoutes(provider: Provider, config: EigenConfig) {
  const router = express.Router()
  const db = config.db
  const form = express.urlencoded({ extended: false, limit: '8kb', parameterLimit: 10 })
  const field = (req: Request, name: string) => (typeof req.body?.[name] === 'string' ? (req.body[name] as string) : '')

  /** The account signed in to Eigen in this browser (its session cookie). */
  async function signedIn(req: Request, res: Response) {
    if (!db) return null
    // createContext exists at runtime but not in the published types.
    const ctx = (provider as unknown as { createContext(req: Request, res: Response): unknown }).createContext(req, res)
    const session = await provider.Session.get(ctx as never)
    if (!session.accountId) return null
    const { rows } = await db.query(
      `select id, email, phone, password_hash is not null as has_password, password_hash
       from accounts where id = $1 and disabled_at is null`,
      [session.accountId],
    )
    return rows[0] as { id: string; email: string | null; phone: string | null; has_password: boolean; password_hash: string | null } | undefined ?? null
  }

  const home = (a: NonNullable<Awaited<ReturnType<typeof signedIn>>> | null, msg?: { bad?: string; ok?: string }) =>
    pages.homePage(a && { email: a.email, phone: a.phone, hasPassword: a.has_password }, msg)

  router.get('/', async (req, res, next) => {
    try {
      res.send(home(await signedIn(req, res)))
    } catch (err) {
      next(err)
    }
  })

  router.post('/account/password', form, async (req, res, next) => {
    try {
      const account = await signedIn(req, res)
      if (!account || !db) return void res.redirect(303, '/')
      const v = await hit(db, LIMITS.login, account.id)
      if (!v.allowed) return void res.status(429).send(home(account, { bad: waitMessage(v.retryAfter) }))
      if (account.password_hash && !(await argon2.verify(account.password_hash, field(req, 'current')).catch(() => false))) {
        await audit(db, 'password_change_failed', auditCtx(req), { accountId: account.id })
        return void res.status(401).send(home(account, { bad: 'Your current password is not right.' }))
      }
      const password = field(req, 'password')
      const problem = passwordProblem(password)
      if (problem) return void res.status(400).send(home(account, { bad: problem }))
      await setPassword(db, account.id, password)
      await audit(db, 'password_changed', auditCtx(req), { accountId: account.id })
      res.send(pages.messagePage('Password saved', 'For your safety you have been signed out on every device. Open the app and sign in with your new password.'))
    } catch (err) {
      next(err)
    }
  })

  router.post('/account/signout-everywhere', async (req, res, next) => {
    try {
      const account = await signedIn(req, res)
      if (account && db) {
        await signOutEverywhere(db, account.id)
        await audit(db, 'signout_everywhere', auditCtx(req), { accountId: account.id })
      }
      res.send(pages.messagePage('Signed out everywhere', 'Every device and app signed in with this account has been signed out.'))
    } catch (err) {
      next(err)
    }
  })

  // ── Emailed links ────────────────────────────────────────────────────────

  const expired = () => pages.messagePage('This link has expired', 'Links work once and for a limited time. Ask for a new one from the sign-in page.')

  router.get('/reset', async (req, res, next) => {
    try {
      const token = typeof req.query.token === 'string' ? req.query.token : ''
      if (!db || !(await hit(db, LIMITS.linkIp, req.ip ?? 'unknown')).allowed) return void res.status(429).send(expired())
      if (!(await readLink(db, 'reset_password', token))) return void res.status(400).send(expired())
      res.send(pages.resetLinkPage(token))
    } catch (err) {
      next(err)
    }
  })

  router.post('/reset', form, async (req, res, next) => {
    try {
      const token = field(req, 'token')
      const password = field(req, 'password')
      if (!db || !(await hit(db, LIMITS.linkIp, req.ip ?? 'unknown')).allowed) return void res.status(429).send(expired())
      // Check the password before using up the link.
      const problem = passwordProblem(password)
      if (problem) return void res.status(400).send(pages.resetLinkPage(token, { bad: problem }))
      const link = await readLink(db, 'reset_password', token, { consume: true })
      if (!link) return void res.status(400).send(expired())
      await setPassword(db, link.account_id, password)
      // Clicking a link sent to the email proves the mailbox, as verifying would.
      await markVerified(db, link.account_id, 'email')
      await audit(db, 'password_reset', auditCtx(req), { accountId: link.account_id, detail: 'email' })
      res.send(pages.messagePage('Password saved', 'You have been signed out on every device. Open the app and sign in with your new password.'))
    } catch (err) {
      next(err)
    }
  })

  router.get('/verify-email', async (req, res, next) => {
    try {
      const token = typeof req.query.token === 'string' ? req.query.token : ''
      if (!db || !(await hit(db, LIMITS.linkIp, req.ip ?? 'unknown')).allowed) return void res.status(429).send(expired())
      const link = await readLink(db, 'verify_email', token, { consume: true })
      if (!link) return void res.status(400).send(expired())
      // Only if the account still has that email (it may have changed since).
      await db.query(
        `update accounts set email_verified_at = coalesce(email_verified_at, now()), updated_at = now()
         where id = $1 and email = $2`,
        [link.account_id, link.target],
      )
      await audit(db, 'email_verified', auditCtx(req), { accountId: link.account_id })
      res.send(pages.messagePage('Email confirmed', 'Thanks. You can close this page.'))
    } catch (err) {
      next(err)
    }
  })

  return router
}
