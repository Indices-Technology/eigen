import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import type { Db } from './accounts.ts'

/**
 * One-time secrets: 6-digit codes (WhatsApp or email) and emailed links (migration 003).
 * Links (32 random bytes) are stored as SHA-256: nothing to enumerate.
 * Codes are stored as an HMAC keyed from COOKIE_KEYS: a plain hash of a
 * 6-digit code falls to a million guesses, so a copy of the database alone
 * would reveal live codes. With the key outside the database, it doesn't.
 * Fast hashes are fine here, unlike passwords: the secrets are random,
 * short-lived and attempt-limited.
 */

export type Purpose = 'signin' | 'verify_email' | 'reset_password'

const sha256 = (s: string) => createHash('sha256').update(s).digest()

/** Keyed code hash. A derived sub-key, so the cookie key itself never touches codes. */
const codeMac = (key: string, target: string, code: string) =>
  createHmac('sha256', createHmac('sha256', key).update('eigen one-time codes').digest())
    .update(`${target}:${code}`)
    .digest()

/** Wrong guesses one code survives. */
export const MAX_CODE_ATTEMPTS = 5

const TTL_SEC: Record<Purpose, number> = {
  signin: 10 * 60, // MarketX: 10 minutes
  reset_password: 15 * 60, // MarketX: 15 minutes
  verify_email: 24 * 60 * 60, // MarketX: 24 hours
}

/** A fresh 6-digit code for a phone or email. Earlier unused codes for it stop working. */
export async function issueCode(db: Db, keys: string[], purpose: Purpose, target: string, accountId?: string) {
  // crypto.randomInt, not Math.random (which MarketX used): Math.random is
  // predictable enough that codes could be guessed from earlier ones.
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  await db.query(
    `update one_time_codes set consumed_at = now()
     where purpose = $1 and target = $2 and consumed_at is null`,
    [purpose, target],
  )
  await db.query(
    `insert into one_time_codes (purpose, target, account_id, secret_hash, expires_at)
     values ($1, $2, $3, $4, now() + make_interval(secs => $5))`,
    [purpose, target, accountId ?? null, codeMac(keys[0], target, code), TTL_SEC[purpose]],
  )
  return code
}

/**
 * Checks a typed code against the newest live one for this target. Right:
 * consumed (single use). Wrong: counts a strike; the 5th kills the code.
 * Every key is tried, so rotating COOKIE_KEYS doesn't kill codes in flight.
 */
export async function checkCode(db: Db, keys: string[], purpose: Purpose, target: string, code: string) {
  const { rows } = await db.query(
    `select id, secret_hash, account_id from one_time_codes
     where purpose = $1 and target = $2 and consumed_at is null and expires_at > now()
       and attempts < $3
     order by created_at desc limit 1`,
    [purpose, target, MAX_CODE_ATTEMPTS],
  )
  const row = rows[0]
  if (!row) return { ok: false as const }
  const ok = /^\d{6}$/.test(code) && keys.some((k) => timingSafeEqual(row.secret_hash, codeMac(k, target, code)))
  // Consume or count in one guarded statement, so two parallel requests with
  // the right code can't both succeed.
  const { rowCount } = await db.query(
    ok
      ? 'update one_time_codes set consumed_at = now() where id = $1 and consumed_at is null'
      : 'update one_time_codes set attempts = attempts + 1 where id = $1',
    [row.id],
  )
  return ok && rowCount === 1 ? { ok: true as const, accountId: row.account_id as string | null } : { ok: false as const }
}

/** A link secret (256 bits), for emails. Returns the token to put in the URL. */
export async function issueLink(db: Db, purpose: Purpose, target: string, accountId: string) {
  const token = randomBytes(32).toString('base64url')
  await db.query(
    `update one_time_codes set consumed_at = now()
     where purpose = $1 and account_id = $2 and consumed_at is null`,
    [purpose, accountId],
  )
  await db.query(
    `insert into one_time_codes (purpose, target, account_id, secret_hash, expires_at)
     values ($1, $2, $3, $4, now() + make_interval(secs => $5))`,
    [purpose, target, accountId, sha256(token), TTL_SEC[purpose]],
  )
  return token
}

/** The link's details if it is live; `consume` marks it used in the same step. */
export async function readLink(db: Db, purpose: Purpose, token: string, { consume = false } = {}) {
  const { rows } = await db.query(
    `${consume ? 'update one_time_codes set consumed_at = now()' : 'select account_id, target from one_time_codes'}
     where purpose = $1 and secret_hash = $2 and consumed_at is null and expires_at > now()
     ${consume ? 'returning account_id, target' : ''}`,
    [purpose, sha256(token)],
  )
  return rows[0] as { account_id: string; target: string } | undefined
}
