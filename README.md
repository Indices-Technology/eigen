# Eigen

**Eigen is the Indices identity service: one account, one sign-in, for every Indices app.**

Users see it as **Indices Account** / **Sign in with Indices**, at `https://accounts.indicestech.com`. MarketX, Dasah, Axioms, ScaleX, Posta and every app after them are *clients* of Eigen. None of them stores passwords or issues login tokens of its own.

*Eigen* is German for "own, self". An eigenvector keeps its direction under a transformation; your identity stays the same across every app.

> **Status:** every sign-in method works end to end (50 tests): password, codes by WhatsApp or email, Google, sign-up, reset, account page, logout, refresh tokens. Not deployed; no app connected yet. MarketX import script ready (67 accounts, report clean), not applied.

## Scope

**Eigen owns:** who you are. Credentials (password hashes, OTPs, Google links), sessions, and token issuance over OpenID Connect (OIDC).

**Eigen does not own:** what you may do. Roles like seller, support_agent and admin, and profile data like username and avatar, stay in each app.

## Decisions

Each lasting decision is an ADR in [docs/decisions/](docs/decisions/README.md): the options, why we chose, and what would change our mind.

## Plan

Eigen is built and proven on its own first. Then MarketX connects exactly the way a third-party app would, through the public OIDC endpoints and nothing else. If MarketX can only use the front door, so can every future app.

1. **Decisions** (ADRs 0001-0005). *Done.*
2. **Schema + migrations.** `accounts`, `identities`, `oidc_payloads`. *Done.* Runner: per-file transactions, advisory lock, checksums of applied files.
3. **Provider running.** `oidc-provider` mounted, discovery, signing keys + JWKS, Postgres adapter. *Done.*
4. **Email + password sign-in**, end to end (`src/signin.test.ts`). *Done.*
5. **Codes (WhatsApp or email), Google, sign-up, reset, account page.** *Done.*
6. **Hardening.** Rate limits, refresh-token rotation, logout, expired-row cleanup, audit log, security headers (ADR-0007). *Done.* Key rotation: add the new key first in JWKS, remove the old one a day later.
7. **Connect MarketX as a client.** One-time credential import (`scripts/import-marketx.ts`, report-only unless `--apply`; argon2 hashes carry over; placeholder emails become NULL), MarketX sign-in redirects to Eigen.

Earlier work in MarketX (ES256 + JWKS, 2026-10-27) is superseded: once MarketX is a client it issues no tokens at all. That code is uncommitted and should not be deployed.

## Run

```bash
npm install
npm run keygen    # prints JWKS= and COOKIE_KEYS= lines for .env (ADR-0006)
npm run dev       # :4200
npm run migrate   # applies migrations/ to DATABASE_URL
npm test          # DB tests skip unless TEST_DATABASE_URL is set
```

## Database

Two local databases: one for running Eigen, one that tests fill with throwaway schemas.

With the Postgres 17 already installed on this machine:

```bash
psql -U postgres -c "create database eigen"
psql -U postgres -c "create database eigen_test"
```

Or with Docker:

```bash
docker run -d --name eigen-pg -e POSTGRES_PASSWORD=dev -p 5433:5432 postgres:17-alpine
docker exec eigen-pg psql -U postgres -c "create database eigen" -c "create database eigen_test"
```

Then copy `.env.example` to `.env` and fill in both URLs. In production, `DATABASE_URL` is Eigen's own Neon database, never MarketX's (ADR-0002). Run migrations over the **direct** (non-pooler) URL.

## Runbook

- **Someone is locked out.** `delete from rate_limits where key like '%:ada@example.com';` Keys are `<limit name>:<email, phone, IP or account id>`, e.g. `login:ada@example.com`, `otp-send:+2348012345678`.
- **Who did what.** `select * from audit_events where account_id = '...' order by created_at desc;`
- **Refresh tokens.** An app gets one only with scope `offline_access` and `prompt=consent` (OIDC rule), and only if its client allows `refresh_token`.
- **Cloudflare.** If the orange-cloud proxy is on, set `TRUST_PROXY_HOPS=2`.
- **Dev messages.** Without WhatsApp/Resend keys, codes and links print to the console.
