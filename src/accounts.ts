import argon2 from 'argon2'
import type pg from 'pg'

export type Db = Pick<pg.Pool, 'query'>

export interface Account {
  id: string
  email: string | null
  email_verified_at: Date | null
  phone: string | null
  phone_verified_at: Date | null
  disabled_at: Date | null
}

/** Same parameters as MarketX, so imported hashes verify unchanged (ADR-0004). */
export function hashPassword(password: string) {
  return argon2.hash(password, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 })
}

// Verified against when the account doesn't exist, so "no such user" takes as
// long as "wrong password". Otherwise response time reveals who has an account.
const DUMMY_HASH = await hashPassword('dummy-password-for-timing')

/**
 * Turns what someone typed into how we store it: emails lowercased, Nigerian
 * local numbers (080...) into E.164 (+23480...). Null if it is neither.
 */
export function normalizeIdentifier(input: string): { email: string } | { phone: string } | null {
  const value = input.trim()
  if (value.includes('@')) {
    // Shape check only; whether the mailbox exists is proven by the emailed link.
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254 ? { email: value.toLowerCase() } : null
  }
  const digits = value.replace(/[\s()-]/g, '')
  if (/^0[789][01]\d{8}$/.test(digits)) return { phone: `+234${digits.slice(1)}` }
  if (/^\+[1-9]\d{6,14}$/.test(digits)) return { phone: digits }
  return null
}

// MarketX's list (server/utils/auth/passwordValidator.ts).
const COMMON_PASSWORDS = new Set([
  'password123', 'password1234', 'qwerty123', 'letmein123', 'welcome123', 'monkey123', 'dragon123',
  'master123', 'sunshine123', 'princess123', 'football123', 'shadow123', 'michael123', 'superman123', 'batman123',
])

/**
 * MarketX's rules, unchanged (OWASP-based): 12+ characters, upper, lower,
 * number, symbol, not a common password. Returns what's wrong, or null.
 * ponytail: no breached-password (HIBP) check yet; add it if MarketX does.
 */
export function passwordProblem(password: string): string | null {
  if (password.length < 12) return 'Use at least 12 characters.'
  if (password.length > 256) return 'That password is too long.'
  if (!/[A-Z]/.test(password)) return 'Add at least one capital letter.'
  if (!/[a-z]/.test(password)) return 'Add at least one small letter.'
  if (!/[0-9]/.test(password)) return 'Add at least one number.'
  if (!/[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(password)) return 'Add at least one symbol, like ! or #.'
  if (COMMON_PASSWORDS.has(password.toLowerCase())) return 'That password is too common. Choose another.'
  return null
}

const COLUMNS = 'id, email, email_verified_at, phone, phone_verified_at, disabled_at'

/** An active account by id (what tokens are issued for). */
export async function findAccount(db: Db, id: string): Promise<Account | undefined> {
  const { rows } = await db.query(`select ${COLUMNS} from accounts where id = $1 and disabled_at is null`, [id])
  return rows[0]
}

/** Any account (disabled included) by normalized email or phone. */
export async function findByIdentifier(db: Db, key: { email: string } | { phone: string }): Promise<Account | undefined> {
  const { rows } = await db.query(
    `select ${COLUMNS} from accounts where ${'email' in key ? 'email' : 'phone'} = $1`,
    ['email' in key ? key.email : key.phone],
  )
  return rows[0]
}

/**
 * The account for this identifier and password, or null. One answer for
 * "no such account", "no password set" and "wrong password", so the form
 * can't be used to find out who is registered. A disabled account is only
 * reported after the right password, so only its owner learns it (as MarketX).
 */
export async function verifyPassword(db: Db, identifier: string, password: string): Promise<Account | null> {
  const key = normalizeIdentifier(identifier)
  const { rows } = key
    ? await db.query(
        `select ${COLUMNS}, password_hash from accounts where ${'email' in key ? 'email' : 'phone'} = $1`,
        ['email' in key ? key.email : key.phone],
      )
    : { rows: [] }
  const row = rows[0]
  const ok = await argon2.verify(row?.password_hash ?? DUMMY_HASH, password).catch(() => false)
  if (!row?.password_hash || !ok) return null
  const { password_hash: _, ...account } = row
  return account
}

export async function createAccount(
  db: Db,
  a: { email?: string; emailVerified?: boolean; phone?: string; phoneVerified?: boolean; passwordHash?: string },
): Promise<Account> {
  const { rows } = await db.query(
    `insert into accounts (email, email_verified_at, phone, phone_verified_at, password_hash)
     values ($1, case when $2 then now() end, $3, case when $4 then now() end, $5)
     returning ${COLUMNS}`,
    [a.email ?? null, Boolean(a.emailVerified), a.phone ?? null, Boolean(a.phoneVerified), a.passwordHash ?? null],
  )
  return rows[0]
}

export async function markVerified(db: Db, id: string, what: 'email' | 'phone') {
  await db.query(
    `update accounts set ${what}_verified_at = coalesce(${what}_verified_at, now()), updated_at = now() where id = $1`,
    [id],
  )
}

/**
 * Sets a new password and signs the account out everywhere: every session,
 * grant and token Eigen holds for it (as MarketX's reset did). Anyone who
 * knew the old password loses access at the same moment.
 */
export async function setPassword(db: Db, id: string, password: string) {
  await db.query('update accounts set password_hash = $2, updated_at = now() where id = $1', [id, await hashPassword(password)])
  await signOutEverywhere(db, id)
}

export async function signOutEverywhere(db: Db, id: string) {
  // ponytail: scans oidc_payloads by JSON field; add an account_id column + index past ~100k rows.
  await db.query(`delete from oidc_payloads where payload->>'accountId' = $1`, [id])
}

/** The account linked to this Google `sub`, if any. */
export async function findByGoogleSubject(db: Db, subject: string): Promise<Account | undefined> {
  const { rows } = await db.query(
    `select ${COLUMNS.split(', ').map((c) => `a.${c}`).join(', ')} from identities i
     join accounts a on a.id = i.account_id where i.provider = 'google' and i.subject = $1`,
    [subject],
  )
  if (rows[0]) await db.query(`update identities set last_used_at = now() where provider = 'google' and subject = $1`, [subject])
  return rows[0]
}

export async function linkGoogle(db: Db, accountId: string, subject: string, email: string | undefined) {
  await db.query(
    `insert into identities (account_id, provider, subject, email, last_used_at)
     values ($1, 'google', $2, $3, now()) on conflict (provider, subject) do nothing`,
    [accountId, subject, email ?? null],
  )
}

/**
 * Someone just proved they own this account's email (Google) or phone
 * (WhatsApp code), but the account never verified it. Before letting them in,
 * remove what the unverified creator set up. Otherwise: an attacker signs up
 * with the victim's email and a password, the victim later signs in with
 * Google, and the attacker's password still opens the victim's account
 * ("pre-account hijacking"). Returns false when the OTHER identifier is
 * verified: two different people may be involved, so refuse and let support
 * sort it out.
 */
export async function claimUnverified(db: Db, account: Account, proven: 'email' | 'phone'): Promise<boolean> {
  const other = proven === 'email' ? 'phone' : 'email'
  if (account[`${proven}_verified_at`]) return true
  if (account[`${other}_verified_at`]) return false
  await db.query(
    `update accounts set password_hash = null, ${other} = null, ${other}_verified_at = null,
       ${proven}_verified_at = now(), updated_at = now() where id = $1`,
    [account.id],
  )
  await signOutEverywhere(db, account.id)
  Object.assign(account, { [other]: null, [`${proven}_verified_at`]: new Date() })
  return true
}
