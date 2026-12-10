import type { Db } from './accounts.ts'

/**
 * Fixed-window rate limits with lockout, in Postgres (ADR-0007). Numbers are
 * MarketX's (server/config/rateLimits.ts) unless noted, so Eigen is never
 * looser than what it replaces.
 */
export interface Limit {
  name: string
  max: number
  windowSec: number
  lockSec: number
}

const MIN = 60
const HOUR = 60 * MIN

export const LIMITS = {
  // Guessing one account's password. MarketX LOGIN.
  login: { name: 'login', max: 5, windowSec: 15 * MIN, lockSec: 30 * MIN },
  // Password spraying across many accounts from one network. Failures only,
  // and loose: Nigerian carrier NAT puts many real people behind one IP.
  // MarketX LOGIN_IP.
  loginIp: { name: 'login-ip', max: 30, windowSec: 15 * MIN, lockSec: 30 * MIN },
  // Each WhatsApp code costs money and can be used to spam a number.
  // MarketX allowed 5 per IP per 15 min with no per-phone cap; Eigen adds one.
  otpSendPhone: { name: 'otp-send', max: 3, windowSec: 15 * MIN, lockSec: 30 * MIN },
  otpSendIp: { name: 'otp-send-ip', max: 10, windowSec: 15 * MIN, lockSec: 30 * MIN },
  // Wrong codes for one phone across all its codes (each code also dies after 5).
  otpVerify: { name: 'otp-verify', max: 10, windowSec: 15 * MIN, lockSec: 30 * MIN },
  // MarketX REGISTER.
  signupIp: { name: 'signup-ip', max: 3, windowSec: HOUR, lockSec: HOUR },
  // MarketX FORGOT_PASSWORD / FORGOT_PASSWORD_IP.
  forgot: { name: 'forgot', max: 3, windowSec: HOUR, lockSec: HOUR },
  forgotIp: { name: 'forgot-ip', max: 15, windowSec: HOUR, lockSec: HOUR },
  // MarketX VERIFY_EMAIL_SEND.
  verifyEmailSend: { name: 'verify-send', max: 5, windowSec: 15 * MIN, lockSec: 30 * MIN },
  // Guessing reset/verify links. MarketX VERIFY_EMAIL_TOKEN.
  linkIp: { name: 'link-ip', max: 10, windowSec: 15 * MIN, lockSec: 30 * MIN },
  // Every request that reaches the token endpoint, per IP (refresh abuse).
  // MarketX REFRESH_TOKEN was 10/5min per session; per IP needs headroom.
  // Each /auth visit stores an interaction row for an hour; caps DB bloat from one IP.
  authIp: { name: 'auth-ip', max: 60, windowSec: 5 * MIN, lockSec: 15 * MIN },
  tokenIp: { name: 'token-ip', max: 120, windowSec: 5 * MIN, lockSec: 15 * MIN },
} satisfies Record<string, Limit>

export interface Verdict {
  allowed: boolean
  /** Seconds until the caller may try again (0 when allowed). */
  retryAfter: number
}

/**
 * Counts one attempt and says whether it is allowed. One atomic statement:
 * two instances racing on the same key can't both slip under the limit.
 */
export async function hit(db: Db, limit: Limit, subject: string): Promise<Verdict> {
  const { rows } = await db.query(
    `insert into rate_limits as r (key, count, window_start)
     values ($1, 1, now())
     on conflict (key) do update set
       count = case when r.window_start <= now() - make_interval(secs => $2) then 1 else r.count + 1 end,
       window_start = case when r.window_start <= now() - make_interval(secs => $2) then now() else r.window_start end,
       locked_until = case
         when r.locked_until > now() then r.locked_until
         when (case when r.window_start <= now() - make_interval(secs => $2) then 1 else r.count + 1 end) > $3
           then now() + make_interval(secs => $4)
         else null end
     returning count, ceil(extract(epoch from greatest(locked_until - now(), interval '0')))::int as retry`,
    [`${limit.name}:${subject}`, limit.windowSec, limit.max, limit.lockSec],
  )
  const retry = rows[0].retry as number
  return retry > 0 ? { allowed: false, retryAfter: retry } : { allowed: true, retryAfter: 0 }
}

/** Is this key locked right now? Doesn't count an attempt (for failures-only limits). */
export async function peek(db: Db, limit: Limit, subject: string): Promise<Verdict> {
  const { rows } = await db.query(
    `select ceil(extract(epoch from locked_until - now()))::int as retry
     from rate_limits where key = $1 and locked_until > now()`,
    [`${limit.name}:${subject}`],
  )
  return rows[0] ? { allowed: false, retryAfter: rows[0].retry } : { allowed: true, retryAfter: 0 }
}

/** Forget a key, e.g. after a successful login. */
export async function clear(db: Db, limit: Limit, subject: string) {
  await db.query('delete from rate_limits where key = $1', [`${limit.name}:${subject}`])
}

/** "Try again in 25 minutes", for people, not machines. */
export function waitMessage(seconds: number) {
  const minutes = Math.max(1, Math.ceil(seconds / 60))
  return `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`
}
