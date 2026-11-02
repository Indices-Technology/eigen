# ADR-0002: Eigen owns its own Postgres; same user IDs; plain SQL

- **Status:** Accepted
- **Date:** 2026-10-30
- **Decision owners:** Joshua

## Context

Credentials (password hashes, phone, email verification) live in MarketX's
`Profile` table today, mixed with profile data (username, avatar, bio). Eigen
needs its own source of truth for who a user is.

## Decision drivers

- Independence: Eigen must keep working if MarketX's database is down, moved
  or rewritten
- Least privilege: an app's database should hold no password hashes
- No ID migration in any app
- Understandability: the schema is small and should be fully visible

## Options considered

### Option A: Eigen reads MarketX's `Profile` table

Advantages:
- No data migration.

Disadvantages:
- Eigen depends on MarketX's schema; any MarketX migration can break login
  for every app. This is "shared database integration", a well-known
  anti-pattern between services.

### Option B: Eigen has its own database (chosen)

Advantages:
- Clear ownership: Eigen holds credentials, apps hold profiles.
- Can be backed up, restricted and audited separately.

Disadvantages:
- One-time credential copy from MarketX, and a cutover moment.

### ORM sub-decision: Prisma vs plain SQL (`pg`)

Prisma is what MarketX uses. For Eigen the schema is about four tables, and
the point of this project is to understand identity end to end. Plain SQL
keeps every constraint, index and transaction visible, and avoids Prisma 7's
driver-adapter setup. We use `pg` with hand-written, numbered migration files.

## Decision

1. Eigen has its own Postgres database. No app reads it; apps learn about a
   user only through OIDC (ID token, userinfo).
2. Account IDs are UUIDs. Accounts copied from MarketX keep their MarketX
   `Profile.id`, so a token's `sub` equals the ID every app already uses.
3. Profile data (username, avatar, bio, roles) stays in each app.
4. Access via `pg`; schema changes are numbered `.sql` files in
   `migrations/`, applied in order, each in its own transaction, recorded in
   `schema_migrations`.

## Consequences

### Positive
- MarketX can drop `password_hash` and phone-verification columns at the end.
- The whole identity schema is readable in a few SQL files.

### Negative / trade-offs
- No generated types: row types are written by hand next to the queries.
- Two databases to run (a second Neon database costs nothing at this size).

### Risks and mitigations
- Drift between MarketX and Eigen during cutover (someone signs up on
  MarketX after the copy). Mitigation: the copy runs at the moment MarketX's
  own sign-up is switched off and redirected to Eigen.

## Revisit triggers

- Schema grows past ~10 tables or queries get repetitive enough that a query
  builder pays for itself (Kysely is the likely next step, not Prisma).
