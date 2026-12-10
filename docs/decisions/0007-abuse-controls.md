# ADR-0007: Abuse controls: Postgres rate limits, strict headers, one accepted leak

- **Status:** Accepted
- **Date:** 2026-12-10
- **Decision owners:** Joshua

## Context

A sign-in service is the most attacked part of any product. The attacks we
must blunt: password guessing against one account, password spraying from one
network, SMS/WhatsApp "pumping" (sending codes to burn our money), code
guessing, forms posted from other sites (CSRF), the page loaded inside another
site (clickjacking), and learning who has an account (enumeration).

MarketX already had limits for most of these (`server/config/rateLimits.ts`,
Redis). Eigen must be no weaker. It has no Redis: one fewer service to run and
pay for.

## Decision

### 1. Rate limits live in Postgres (`rate_limits` table)

Fixed window plus a lockout, one atomic `insert ... on conflict do update` per
check, so two requests at once can't both slip under the limit. Numbers are
MarketX's where it had one (`src/rateLimit.ts`):

| Limit | Key | Max | Window | Lockout |
|---|---|---|---|---|
| Password guesses | email/phone | 5 | 15 min | 30 min |
| Password failures | IP | 30 | 15 min | 30 min |
| Codes sent | phone/email | 3 | 15 min | 30 min |
| Codes sent | IP | 10 | 15 min | 30 min |
| Wrong codes | phone/email | 10 | 15 min | 30 min |
| Sign-ups | IP | 3 | 1 h | 1 h |
| Reset requests | email/phone | 3 | 1 h | 1 h |
| Reset requests | IP | 15 | 1 h | 1 h |
| Confirm-email sends | account | 5 | 15 min | 30 min |
| Reset-link use | IP | 10 | 15 min | 30 min |
| Start sign-in (`/auth`) | IP | 60 | 5 min | 15 min |
| Token endpoint | IP | 120 | 5 min | 15 min |

Each code also dies after 5 wrong tries, and a new code kills the old one.
Codes are stored as an HMAC under a key derived from `COOKIE_KEYS`, not a
plain hash: a plain hash of 6 digits falls to a million guesses, so a stolen
database copy would reveal live codes. Rotating `COOKIE_KEYS` keeps codes in
flight working (every listed key is tried).

The per-IP password limit counts **failures only**, so an office or campus on
one IP where people type the right password is never locked out.

Client IPs come from `X-Forwarded-For`, trusting exactly `TRUST_PROXY_HOPS`
proxies (1 on Railway, 2 if Cloudflare proxies the domain). Wrong value =
either everyone shares one IP (too low) or attackers can fake theirs (too
high), so Eigen refuses to start on a nonsense value.

### 2. Headers and forms

- CSP `default-src 'none'`: no scripts at all on Eigen's pages; forms may only
  post to Eigen and the registered apps. `frame-ancestors 'none'` and
  `X-Frame-Options: DENY` stop clickjacking.
- Eigen's own POSTs check `Origin` / `Sec-Fetch-Site`; cookies are
  `SameSite=Lax`; every sign-in screen is bound to the browser's interaction
  cookie, so a stolen URL is useless.
- `Referrer-Policy: no-referrer` keeps reset tokens out of other sites' logs.

### 3. First-party apps skip the consent screen

Every client today is an Indices app, so Eigen grants the requested scopes
without asking. A third-party client needs a real consent screen first.

### 4. One accepted enumeration leak: sign-up

Password sign-in and both reset paths give the same answer whether or not an
account exists. Sign-up says "an account with this email already exists",
because the alternative (pretend success, then email the owner) confuses real
people more than it stops attackers. It sits behind 3 sign-ups per IP per hour.

## Consequences

### Positive
- MarketX's limits carried over, plus new ones (`/auth`, `/token`, per-code
  attempts). No Redis.
- Every block and failure is written to `audit_events`. Rows are kept 365
  days; IP address and browser are wiped after 90 (personal data, little use
  after a fresh incident). Emails and phone numbers stay, because "who tried
  to get into ada@...?" is the question investigations ask. Access is by
  database credentials only: only Eigen's service and its operator hold them.
- ID tokens can't be recalled during their 1-hour life. Apps must verify
  them (signature against `/jwks`, `iss`, `aud`, `exp`, `nonce`) once at
  sign-in, then run their own session; never use an ID token as the session.

### Negative / trade-offs
- Each limited request is one extra database write. Fine at our size.
- A locked-out person waits it out, or support clears it:
  `delete from rate_limits where key like '%:ada@example.com';`
- No breached-password check (HIBP) yet; the common-password list covers the
  worst ones.

## Revisit triggers

- Sustained traffic where rate-limit writes show up in database load: move
  limits to Redis.
- A third-party client: build the consent screen (point 3).
- Credential-stuffing seen in `audit_events`: add HIBP and/or a CAPTCHA.
