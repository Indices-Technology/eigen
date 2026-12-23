import { createHmac, timingSafeEqual } from 'node:crypto'
import express, { type Request, type Response } from 'express'
import type Provider from 'oidc-provider'
import {
  claimUnverified, createAccount, findByGoogleSubject, findByIdentifier, hashPassword, linkGoogle,
  markVerified, normalizeIdentifier, passwordProblem, setPassword, verifyPassword, type Account, type Db,
} from './accounts.ts'
import { audit, type AuditContext } from './audit.ts'
import { checkCode, issueCode, issueLink } from './codes.ts'
import type { EigenConfig } from './config.ts'
import { googleAuthUrl, googleCallback, googleConfig, type GoogleFlow } from './google.ts'
import { codeEmail, resetEmail, verificationEmail } from './emails.ts'
import { sendEmail, sendWhatsAppCode } from './messaging.ts'
import * as pages from './pages.ts'
import { LIMITS, clear, hit, peek, waitMessage } from './rateLimit.ts'

/**
 * Eigen's sign-in screens. oidc-provider sends the browser to
 * /interaction/:uid whenever it needs the person; we call interactionFinished
 * and it takes over again. Every interaction is bound to a cookie the library
 * set, so interactionDetails fails for a uid that isn't this browser's.
 */

type Html = (msg?: { bad?: string; ok?: string }) => string
const form = express.urlencoded({ extended: false, limit: '8kb', parameterLimit: 20 })
const field = (req: Request, name: string) => (typeof req.body?.[name] === 'string' ? (req.body[name] as string) : '')
export const auditCtx = (req: Request): AuditContext => ({ ip: req.ip, userAgent: req.get('user-agent') })

export function interactions(provider: Provider, config: EigenConfig) {
  const router = express.Router()
  const db = config.db
  const google = config.google
  const ip = (req: Request) => req.ip ?? 'unknown'

  /** Ends the interaction as a signed-in account; refuses disabled ones. */
  async function finish(req: Request, res: Response, account: Account, method: 'pwd' | 'otp' | 'google', render: Html) {
    if (account.disabled_at) {
      await audit(db, 'login_blocked', auditCtx(req), { accountId: account.id, detail: 'disabled' })
      return void res.status(403).send(render({ bad: 'This account has been disabled. Contact support@indicestech.com.' }))
    }
    await audit(db, 'login', auditCtx(req), { accountId: account.id, detail: method })
    await provider.interactionFinished(req, res, { login: { accountId: account.id, amr: [method] } }, { mergeWithLastSubmission: false })
  }

  /** The interaction this browser is in, or a friendly dead end. */
  async function details(req: Request, res: Response) {
    try {
      const d = await provider.interactionDetails(req, res)
      res.locals.app = await appFor(provider, d.params.client_id)
      return d
    } catch {
      res.status(400).send(pages.messagePage('This sign-in has expired', 'Go back to the app and tap Sign in again.'))
      return null
    }
  }

  const login = (res: Response, uid: string, v: Partial<pages.LoginView> = {}) =>
    pages.loginPage({ uid, tab: 'code', google: Boolean(google), app: res.locals.app, ...v })

  // ── Entry ────────────────────────────────────────────────────────────────

  router.get('/:uid', async (req, res, next) => {
    try {
      const d = await details(req, res)
      if (!d) return
      if (d.prompt.name === 'consent') return void (await grantConsent(provider, d, req, res))
      const tab = req.query.tab === 'password' ? 'password' : 'code'
      res.send(login(res, req.params.uid, { tab }))
    } catch (err) {
      next(err)
    }
  })

  // ── Password ─────────────────────────────────────────────────────────────

  router.post('/:uid/login', form, async (req, res, next) => {
    try {
      if (!(await details(req, res))) return
      const identifier = field(req, 'identifier').slice(0, 254)
      const password = field(req, 'password')
      const render: Html = (msg) => login(res, req.params.uid, { tab: 'password', identifier, msg })
      const key = normalizeIdentifier(identifier)
      const who = key ? ('email' in key ? key.email : key.phone) : identifier.toLowerCase()
      if (!db) return void res.status(401).send(render({ bad: 'That email, phone or password is not right.' }))

      // Spraying from one network: checked first, counted only on failure,
      // so a busy shared IP of people typing correct passwords is unaffected.
      const ipVerdict = await peek(db, LIMITS.loginIp, ip(req))
      // Guessing one account: counted on every attempt (MarketX).
      const idVerdict = ipVerdict.allowed ? await hit(db, LIMITS.login, who) : ipVerdict
      if (!idVerdict.allowed) {
        await audit(db, 'login_rate_limited', auditCtx(req), { identifier: who })
        return void res.status(429).send(render({ bad: waitMessage(idVerdict.retryAfter) }))
      }

      const account = await verifyPassword(db, identifier, password.slice(0, 1024))
      if (!account) {
        await hit(db, LIMITS.loginIp, ip(req))
        await audit(db, 'login_failed', auditCtx(req), { identifier: who })
        return void res.status(401).send(render({ bad: 'That email, phone or password is not right.' }))
      }
      await clear(db, LIMITS.login, who)
      await finish(req, res, account, 'pwd', render)
    } catch (err) {
      next(err)
    }
  })

  // ── Sign-in code: WhatsApp for a phone, email for an email ───────────────

  type Key = { email: string } | { phone: string }
  const targetOf = (key: Key) => ('email' in key ? key.email : key.phone)

  /** Sends a code; returns an error message for the person, or null. */
  async function sendCode(req: Request, purpose: 'signin' | 'reset_password', key: Key, accountId?: string) {
    if (!db) return 'Sign-in is unavailable right now.'
    const target = targetOf(key)
    for (const [limit, subject] of [[LIMITS.otpSendIp, ip(req)], [LIMITS.otpSendPhone, target]] as const) {
      const v = await hit(db, limit, subject)
      if (!v.allowed) {
        await audit(db, 'otp_rate_limited', auditCtx(req), { identifier: target, detail: limit.name })
        return waitMessage(v.retryAfter)
      }
    }
    const code = await issueCode(db, keys(config), purpose, target, accountId)
    try {
      if ('phone' in key) {
        await sendWhatsAppCode(config, key.phone, code)
      } else {
        const mail = codeEmail(code)
        await sendEmail(config, key.email, mail.subject, mail.text, mail.html)
      }
    } catch (err) {
      console.error('[otp]', (err as Error).message)
      await audit(db, 'otp_send_failed', auditCtx(req), { identifier: target, accountId, detail: purpose })
      return 'phone' in key
        ? "We couldn't send a WhatsApp message to that number. Check it and try again."
        : "We couldn't send an email to that address. Check it and try again."
    }
    await audit(db, 'otp_sent', auditCtx(req), { identifier: target, accountId, detail: purpose })
    return null
  }

  /** Checks a code under the per-target verify limit. */
  async function verifyCode(req: Request, purpose: 'signin' | 'reset_password', target: string, code: string) {
    if (!db) return { error: 'Sign-in is unavailable right now.' }
    const v = await peek(db, LIMITS.otpVerify, target)
    if (!v.allowed) return { error: waitMessage(v.retryAfter) }
    const result = await checkCode(db, keys(config), purpose, target, code.trim())
    if (!result.ok) {
      await hit(db, LIMITS.otpVerify, target)
      await audit(db, 'otp_failed', auditCtx(req), { identifier: target, detail: purpose })
      return { error: 'That code is not right or has expired.' }
    }
    await clear(db, LIMITS.otpVerify, target)
    return { accountId: result.accountId }
  }

  router.post('/:uid/code', form, async (req, res, next) => {
    try {
      if (!(await details(req, res))) return
      const typed = field(req, 'identifier').slice(0, 254)
      const key = normalizeIdentifier(typed)
      if (!key) {
        return void res.status(400).send(login(res, req.params.uid, { identifier: typed, msg: { bad: 'Enter a phone number like 0801 234 5678, or an email.' } }))
      }
      const existing = db && (await findByIdentifier(db, key))
      const error = await sendCode(req, 'signin', key, existing?.id)
      if (error) return void res.status(429).send(login(res, req.params.uid, { identifier: typed, msg: { bad: error } }))
      res.send(pages.codePage(req.params.uid, targetOf(key), undefined, res.locals.app))
    } catch (err) {
      next(err)
    }
  })

  router.post('/:uid/code/verify', form, async (req, res, next) => {
    try {
      if (!(await details(req, res)) || !db) return
      const key = normalizeIdentifier(field(req, 'identifier'))
      if (!key) return void res.redirect(303, `/interaction/${req.params.uid}`)
      const target = targetOf(key)
      const kind = 'email' in key ? 'email' : 'phone'
      const render: Html = (msg) => pages.codePage(req.params.uid, target, msg, res.locals.app)
      const result = await verifyCode(req, 'signin', target, field(req, 'code'))
      if ('error' in result) return void res.status(400).send(render({ bad: result.error }))

      // The code proves this person holds the phone or mailbox. Existing
      // account: sign in. None: create one (MarketX did the same).
      let account = await findByIdentifier(db, key)
      if (account && !account[`${kind}_verified_at`] && !(await claimUnverified(db, account, kind))) {
        await audit(db, 'login_blocked', auditCtx(req), { accountId: account.id, detail: `${kind} conflict` })
        return void res.status(409).send(render({ bad: 'This is on an account we need to check. Contact support@indicestech.com.' }))
      }
      if (account) {
        await markVerified(db, account.id, kind)
      } else {
        const fields = 'email' in key ? { email: key.email, emailVerified: true } : { phone: key.phone, phoneVerified: true }
        account = await createAccount(db, fields).catch(async (err) => {
          // Two tabs racing to create the same account: the loser signs in.
          if (err.code === '23505') return (await findByIdentifier(db, key))!
          throw err
        })
        await audit(db, 'signup', auditCtx(req), { accountId: account.id, detail: `${kind} code` })
      }
      await finish(req, res, account, 'otp', render)
    } catch (err) {
      next(err)
    }
  })

  // ── Google ───────────────────────────────────────────────────────────────

  router.get('/:uid/google', async (req, res, next) => {
    try {
      if (!(await details(req, res))) return
      if (!google) return void res.redirect(303, `/interaction/${req.params.uid}`)
      const { url, flow } = await googleAuthUrl(
        await googleConfig(google),
        `${config.issuer}/callback/google`,
      )
      // The PKCE verifier, state and nonce wait in this browser, signed so
      // they can't be swapped, scoped to the callback path, gone in 10 min.
      res.cookie('eigen_google', sign(config, JSON.stringify({ ...flow, uid: req.params.uid })), {
        httpOnly: true, secure: req.secure, sameSite: 'lax', path: '/callback/google', maxAge: 10 * 60 * 1000,
      })
      res.redirect(303, url.href)
    } catch (err) {
      next(err)
    }
  })

  // ── Sign up (email + password) ───────────────────────────────────────────

  router.get('/:uid/signup', async (req, res, next) => {
    try {
      if (!(await details(req, res))) return
      res.send(pages.signupPage(req.params.uid, { app: res.locals.app }))
    } catch (err) {
      next(err)
    }
  })

  router.post('/:uid/signup', form, async (req, res, next) => {
    try {
      if (!(await details(req, res)) || !db) return
      const email = field(req, 'email').slice(0, 254)
      const password = field(req, 'password')
      const render = (bad: string) => pages.signupPage(req.params.uid, { email, msg: { bad }, app: res.locals.app })
      const key = normalizeIdentifier(email)
      if (!key || !('email' in key)) return void res.status(400).send(render('Enter a valid email address.'))
      const problem = passwordProblem(password)
      if (problem) return void res.status(400).send(render(problem))
      const v = await hit(db, LIMITS.signupIp, ip(req))
      if (!v.allowed) return void res.status(429).send(render(waitMessage(v.retryAfter)))
      // Saying "already in use" lets a visitor test whether an email is
      // registered. Accepted on sign-up only, behind the limit above (ADR-0007);
      // sign-in and reset never reveal it.
      if (await findByIdentifier(db, key)) {
        return void res.status(409).send(render('An account with this email already exists. Sign in, or reset your password.'))
      }
      const account = await createAccount(db, { email: key.email, passwordHash: await hashPassword(password) }).catch((err) => {
        if (err.code === '23505') return null
        throw err
      })
      if (!account) return void res.status(409).send(render('An account with this email already exists. Sign in, or reset your password.'))
      await audit(db, 'signup', auditCtx(req), { accountId: account.id, detail: 'email' })
      await sendVerification(req, account.id, key.email)
      await finish(req, res, account, 'pwd', (msg) => render(msg?.bad ?? ''))
    } catch (err) {
      next(err)
    }
  })

  async function sendVerification(req: Request, accountId: string, email: string) {
    if (!db || !(await hit(db, LIMITS.verifyEmailSend, accountId)).allowed) return
    const token = await issueLink(db, 'verify_email', email, accountId)
    const mail = verificationEmail(`${config.issuer}/verify-email?token=${token}`)
    // A failed email must not undo the sign-up; they can sign in and retry.
    await sendEmail(config, email, mail.subject, mail.text, mail.html).catch((err) => console.error('[email]', err.message))
    await audit(db, 'verify_email_sent', auditCtx(req), { accountId, identifier: email })
  }

  // ── Forgot password ──────────────────────────────────────────────────────

  router.get('/:uid/forgot', async (req, res, next) => {
    try {
      if (!(await details(req, res))) return
      res.send(pages.forgotPage(req.params.uid, { app: res.locals.app }))
    } catch (err) {
      next(err)
    }
  })

  router.post('/:uid/forgot', form, async (req, res, next) => {
    try {
      if (!(await details(req, res)) || !db) return
      const identifier = field(req, 'identifier').slice(0, 254)
      const render = (msg: { bad?: string; ok?: string }) => pages.forgotPage(req.params.uid, { identifier, msg, app: res.locals.app })
      const key = normalizeIdentifier(identifier)
      if (!key) return void res.status(400).send(render({ bad: 'Enter your email or phone number.' }))
      const who = 'email' in key ? key.email : key.phone
      for (const [limit, subject] of [[LIMITS.forgotIp, ip(req)], [LIMITS.forgot, who]] as const) {
        const v = await hit(db, limit, subject)
        if (!v.allowed) return void res.status(429).send(render({ bad: waitMessage(v.retryAfter) }))
      }
      const account = await findByIdentifier(db, key)
      const live = account && !account.disabled_at ? account : undefined
      await audit(db, 'reset_requested', auditCtx(req), { identifier: who, accountId: live?.id })

      // Same answer, same speed, whether or not the account exists: the
      // sending happens after we reply, and its failures (or a full send
      // limit) are only logged. Awaiting it would leak existence by timing.
      if (live) {
        const send = 'email' in key
          ? issueLink(db, 'reset_password', key.email, live.id).then((token) => {
              const mail = resetEmail(`${config.issuer}/reset?token=${token}`)
              return sendEmail(config, key.email, mail.subject, mail.text, mail.html)
            })
          : sendCode(req, 'reset_password', key, live.id).then((error) => {
              if (error) console.error('[reset]', error)
            })
        send.catch((err) => console.error('[reset]', (err as Error).message))
      }
      if ('email' in key) {
        return void res.send(render({ ok: 'If that email has an account, a reset link is on its way. It works for 15 minutes.' }))
      }
      res.send(pages.phoneResetPage(req.params.uid, key.phone, undefined, res.locals.app))
    } catch (err) {
      next(err)
    }
  })

  router.post('/:uid/forgot/phone', form, async (req, res, next) => {
    try {
      if (!(await details(req, res)) || !db) return
      const key = normalizeIdentifier(field(req, 'phone'))
      if (!key || !('phone' in key)) return void res.redirect(303, `/interaction/${req.params.uid}/forgot`)
      const render: Html = (msg) => pages.phoneResetPage(req.params.uid, key.phone, msg, res.locals.app)
      const password = field(req, 'password')
      // Check the password first: a rejected password must not burn the code.
      const problem = passwordProblem(password)
      if (problem) return void res.status(400).send(render({ bad: problem }))
      const result = await verifyCode(req, 'reset_password', key.phone, field(req, 'code'))
      if ('error' in result || !result.accountId) {
        return void res.status(400).send(render({ bad: 'error' in result ? result.error : 'That code is not right or has expired.' }))
      }
      await setPassword(db, result.accountId, password)
      await markVerified(db, result.accountId, 'phone')
      await audit(db, 'password_reset', auditCtx(req), { accountId: result.accountId, detail: 'whatsapp' })
      const account = await findByIdentifier(db, key)
      if (!account) return void res.status(400).send(render({ bad: 'That code is not right or has expired.' }))
      await finish(req, res, account, 'otp', render)
    } catch (err) {
      next(err)
    }
  })

  return router
}

/** /callback/google: Google sends the browser back here (ADR-0003 URL). */
export function googleReturn(provider: Provider, config: EigenConfig) {
  const db = config.db
  return async (req: Request, res: Response, next: express.NextFunction) => {
    try {
      const flow = readSigned(config, req.get('cookie'), 'eigen_google') as GoogleFlow | null
      res.clearCookie('eigen_google', { path: '/callback/google' })
      if (!flow || !config.google || !db) {
        return void res.status(400).send(pages.messagePage('This sign-in has expired', 'Go back to the app and tap Sign in again.'))
      }
      const app = await provider.Interaction.find(flow.uid).then((i) => appFor(provider, i?.params.client_id)).catch(() => undefined)
      const back = (bad: string) =>
        res.status(400).send(pages.loginPage({ uid: flow.uid, tab: 'code', google: true, app, msg: { bad } }))
      if (req.query.error) {
        // access_denied = the person pressed Cancel; anything else is a fault to look into.
        const detail = `${req.query.error}: ${String(req.query.error_description ?? '').slice(0, 200)}`
        await audit(db, 'google_failed', auditCtx(req), { detail })
        if (req.query.error !== 'access_denied') console.error('[google]', detail)
        return void back(req.query.error === 'access_denied' ? 'Google sign-in was cancelled.' : "We couldn't reach Google. Try again.")
      }

      let google
      try {
        const current = new URL(req.originalUrl, config.issuer)
        google = await googleCallback(await googleConfig(config.google), current, flow)
      } catch (err) {
        console.error('[google]', (err as Error).message)
        await audit(db, 'google_failed', auditCtx(req), { detail: (err as Error).message.slice(0, 200) })
        return void back("We couldn't confirm your Google account. Try again.")
      }

      // ADR-0004 linking rules, in order:
      // 1. Google's permanent `sub` already linked: that account.
      let account = await findByGoogleSubject(db, google.subject)
      if (!account) {
        if (!google.email || !google.emailVerified) return void back('Your Google account has no verified email. Use a code or a password instead.')
        const existing = await findByIdentifier(db, { email: google.email })
        if (existing) {
          // 2. Same verified email: link, after removing anything set up by
          //    someone who never proved they own this email.
          if (!(await claimUnverified(db, existing, 'email'))) {
            await audit(db, 'login_blocked', auditCtx(req), { accountId: existing.id, detail: 'email conflict' })
            return void back('This email is on an account we need to check. Contact support@indicestech.com.')
          }
          account = existing
          await audit(db, 'google_linked', auditCtx(req), { accountId: account.id })
        } else {
          // 3. New person: new account.
          account = await createAccount(db, { email: google.email, emailVerified: true })
          await audit(db, 'signup', auditCtx(req), { accountId: account.id, detail: 'google' })
        }
        await linkGoogle(db, account.id, google.subject, google.email)
      }
      if (account.disabled_at) return void back('This account has been disabled. Contact support@indicestech.com.')
      await audit(db, 'login', auditCtx(req), { accountId: account.id, detail: 'google' })
      await provider.interactionFinished(req, res, { login: { accountId: account.id, amr: ['google'] } }, { mergeWithLastSubmission: false })
    } catch (err) {
      next(err)
    }
  }
}

/**
 * Every client today is an Indices app, so there is no "allow X to see your
 * email?" screen: we grant what was asked. A third-party client needs a real
 * consent screen first (ADR-0007).
 */
async function grantConsent(
  provider: Provider,
  details: Awaited<ReturnType<Provider['interactionDetails']>>,
  req: Request,
  res: Response,
) {
  const { prompt, params, session, grantId } = details
  const grant = grantId
    ? await provider.Grant.find(grantId)
    : new provider.Grant({ accountId: session!.accountId, clientId: params.client_id as string })
  if (!grant) throw new Error('grant not found')
  const missing = prompt.details as {
    missingOIDCScope?: string[]
    missingOIDCClaims?: string[]
    missingResourceScopes?: Record<string, string[]>
  }
  if (missing.missingOIDCScope) grant.addOIDCScope(missing.missingOIDCScope.join(' '))
  if (missing.missingOIDCClaims) grant.addOIDCClaims(missing.missingOIDCClaims)
  for (const [indicator, scopes] of Object.entries(missing.missingResourceScopes ?? {})) {
    grant.addResourceScope(indicator, scopes.join(' '))
  }
  await provider.interactionFinished(req, res, { consent: { grantId: await grant.save() } }, { mergeWithLastSubmission: true })
}

// ── Signed cookie values (HMAC with the cookie key) ─────────────────────────

function cookieKey(config: EigenConfig) {
  // Dev without COOKIE_KEYS gets a per-process key: flows survive until restart.
  return config.cookieKeys?.[0] ?? (devKey ??= crypto.randomUUID())
}
let devKey: string | undefined

/** Current key first, then older ones still accepted (rotation). */
const keys = (config: EigenConfig) => (config.cookieKeys?.length ? config.cookieKeys : [cookieKey(config)])

function sign(config: EigenConfig, value: string) {
  const data = Buffer.from(value).toString('base64url')
  return `${data}.${createHmac('sha256', cookieKey(config)).update(data).digest('base64url')}`
}

function readSigned(config: EigenConfig, cookieHeader: string | undefined, name: string): unknown {
  const raw = cookieHeader?.split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1)
  const [data, mac] = decodeURIComponent(raw ?? '').split('.')
  if (!data || !mac) return null
  for (const key of keys(config)) {
    const expected = createHmac('sha256', key).update(data).digest()
    const given = Buffer.from(mac, 'base64url')
    if (given.length === expected.length && timingSafeEqual(given, expected)) {
      try {
        return JSON.parse(Buffer.from(data, 'base64url').toString())
      } catch {
        return null
      }
    }
  }
  return null
}

/** Name and logo of the app asking (client_name / logo_uri), for the page header. */
async function appFor(provider: Provider, clientId: unknown): Promise<pages.App | undefined> {
  const client = typeof clientId === 'string' ? await provider.Client.find(clientId) : undefined
  if (!client) return undefined
  return { name: (client.clientName as string | undefined) ?? client.clientId, logo: client.logoUri as string | undefined }
}
