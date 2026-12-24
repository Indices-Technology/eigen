import pg from 'pg'
import { normalizeIdentifier } from '../src/accounts.ts'

/**
 * One-time copy of MarketX accounts into Eigen (plan step 7, ADR-0002/0004).
 *
 *   MARKETX_DATABASE_URL=... node --env-file=.env scripts/import-marketx.ts          report only
 *   MARKETX_DATABASE_URL=... node --env-file=.env scripts/import-marketx.ts --apply  write to DATABASE_URL
 *
 * Reads MarketX, never writes it. Safe to rerun, and meant to be: until the
 * cutover MarketX is still where passwords change, so each run
 * - adds MarketX accounts Eigen doesn't have,
 * - refreshes accounts nobody has used through Eigen yet (no audit_events
 *   row): MarketX is still their source of truth, so a password changed there
 *   carries over,
 * - leaves alone every account that has been used through Eigen: from that
 *   moment Eigen is the source of truth,
 * - skips and lists clashes (email/phone already on another Eigen account).
 *
 * What carries over: id (so `sub` = Profile.id everywhere), email, phone,
 * verification times, the argon2 password hash (same parameters, ADR-0004).
 * What doesn't: usernames, roles, bans (they stay in MarketX, ADR-0002), and
 * Google links (MarketX never stored Google's `sub`; ADR-0004 links on first
 * Google sign-in by verified email).
 */

const PLACEHOLDER_EMAIL = /@phone\.marketx\.africa$/i

interface Profile {
  id: string
  email: string
  email_verified: boolean
  email_verified_at: Date | null
  phone: string | null
  phone_verified: boolean
  phone_verified_at: Date | null
  password_hash: string
  created_at: Date
  isDemo: boolean
}

export function toAccount(p: Profile) {
  const email = PLACEHOLDER_EMAIL.test(p.email) ? null : p.email.trim().toLowerCase()
  const phoneKey = p.phone ? normalizeIdentifier(p.phone) : null
  const phone = phoneKey && 'phone' in phoneKey ? phoneKey.phone : null
  return {
    id: p.id,
    email,
    email_verified_at: email ? (p.email_verified_at ?? (p.email_verified ? p.created_at : null)) : null,
    phone,
    phone_verified_at: phone ? (p.phone_verified_at ?? (p.phone_verified ? p.created_at : null)) : null,
    password_hash: p.password_hash || null,
    created_at: p.created_at,
    // Why a row is skipped or changed, for the report.
    problem: !email && !phone ? 'no real email and no usable phone' : null,
    note: p.phone && !phone ? `phone "${p.phone}" is not E.164, dropped` : null,
  }
}

if (import.meta.main) {
  const apply = process.argv.includes('--apply')
  const source = new pg.Client({ connectionString: process.env.MARKETX_DATABASE_URL })
  await source.connect()
  const { rows } = await source.query<Profile>(
    `select id, email, email_verified, email_verified_at, phone, phone_verified,
            phone_verified_at, password_hash, created_at, "isDemo"
     from "Profile" order by created_at`,
  )
  await source.end()

  const accounts = rows.map((p) => ({ ...toAccount(p), demo: p.isDemo }))
  const ok = accounts.filter((a) => !a.problem)
  const skipped = accounts.filter((a) => a.problem)
  console.log(`MarketX profiles: ${rows.length}`)
  console.log(`  importable:   ${ok.length} (email ${ok.filter((a) => a.email).length}, phone ${ok.filter((a) => a.phone).length}, both ${ok.filter((a) => a.email && a.phone).length})`)
  console.log(`  demo flagged: ${accounts.filter((a) => a.demo).length} (imported like any other)`)
  console.log(`  skipped:      ${skipped.length}`)
  for (const a of skipped) console.log(`    ${a.id}: ${a.problem}`)
  for (const a of accounts.filter((a) => a.note)) console.log(`    note ${a.id}: ${a.note}`)

  if (!apply) {
    console.log('\nReport only. Rerun with --apply to write to DATABASE_URL.')
  } else {
    const target = new pg.Client({ connectionString: process.env.DATABASE_URL })
    await target.connect()
    try {
      await target.query('begin')
      let inserted = 0
      let refreshed = 0
      const clashes: string[] = []
      for (const a of ok) {
        // Untouched by Eigen and actually different: copy MarketX's current
        // values, unless that would take another account's email or phone.
        const u = await target.query(
          `update accounts set email = $2, email_verified_at = $3, phone = $4, phone_verified_at = $5, password_hash = $6
           where id = $1
             and not exists (select 1 from audit_events e where e.account_id = accounts.id)
             and (email, email_verified_at, phone, phone_verified_at, password_hash)
                 is distinct from ($2::text, $3::timestamptz, $4::text, $5::timestamptz, $6::text)
             and not exists (select 1 from accounts o where o.id <> $1 and (o.email = $2 or o.phone = $4))`,
          [a.id, a.email, a.email_verified_at, a.phone, a.phone_verified_at, a.password_hash],
        )
        if (u.rowCount) {
          refreshed++
          continue
        }
        // Any conflict skips the row: same id = already imported (or created
        // through Eigen and mirrored into MarketX with this id); same email or
        // phone under another id = two accounts for one person, sorted by hand.
        const r = await target.query(
          `insert into accounts (id, email, email_verified_at, phone, phone_verified_at, password_hash, created_at)
           values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing`,
          [a.id, a.email, a.email_verified_at, a.phone, a.phone_verified_at, a.password_hash, a.created_at],
        )
        if (r.rowCount) inserted++
        else if (!(await target.query('select 1 from accounts where id = $1', [a.id])).rowCount) {
          clashes.push(`${a.id} (${a.email ?? a.phone})`)
        }
      }
      await target.query('commit')
      console.log(`\nInserted ${inserted}; refreshed ${refreshed}; ${ok.length - inserted - refreshed - clashes.length} already up to date or used through Eigen.`)
      if (clashes.length) {
        console.log(`NOT imported, email/phone already on a different Eigen account (${clashes.length}):`)
        for (const c of clashes) console.log(`    ${c}`)
      }
    } catch (err) {
      await target.query('rollback').catch(() => {})
      throw err
    } finally {
      await target.end()
    }
  }
}
