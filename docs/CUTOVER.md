# Moving MarketX sign-in to Eigen (cutover)

MarketX web and the MarketX mobile app use the same login endpoints. Until
both sign in through Eigen, MarketX's own login must stay on, and every day
it stays on, new accounts and password changes land only in MarketX. So the
switch happens once, for web and mobile together, with the import run that
same day.

## Before cutover day

- [x] Eigen live at https://accounts.indicestech.com (2026-12-20)
- [x] MarketX web client built, dark (`/api/auth/eigen`, needs `EIGEN_*`)
- [x] Sign-out from MarketX also ends the Eigen session (`eigen_signed_in` cookie)
- [ ] MarketX web deployed with `EIGEN_*` set; test sign-in with a fresh email
- [x] ADR-0005 accepted (mobile signs in through the system browser), 2026-12-23
- [x] Import applied, 75 accounts (2026-12-23); rerun on the day
- [x] MarketX `POST /api/auth/eigen/native` (app posts code + verifier + nonce)
- [ ] Eigen `CLIENTS`: add `marketx-mobile` (below); MarketX:
  `EIGEN_MOBILE_CLIENT_ID=marketx-mobile`, `EIGEN_MOBILE_CLIENT_SECRET=<same secret>`
- [x] Mobile: Eigen sign-in built (2026-12-24), not yet released
- [x] MarketX `EIGEN_ONLY` switch built (2026-12-25), off until cutover
- [ ] Mobile: released to Play and TestFlight
- [ ] Mobile: minimum-version gate, so old app versions are told to update
- [ ] Eigen's own WhatsApp token and an `indicestech.com` email sender
  (optional for MarketX, needed before a second app)

The `marketx-mobile` entry, added to the `CLIENTS` array next to
`marketx-web` (generate the secret yourself, e.g. `openssl rand -base64 32`):

```json
{
  "client_id": "marketx-mobile",
  "client_secret": "<secret>",
  "client_name": "MarketX",
  "logo_uri": "<same as marketx-web>",
  "application_type": "native",
  "redirect_uris": ["com.indicestech.marketx:/oauth"]
}
```

## Posta (`posta-web`)

Posta signs in through Eigen only (no password form of its own), so it must be
live before MarketX turns on `EIGEN_ONLY`. Add to `CLIENTS`:

```json
{
  "client_id": "posta-web",
  "client_secret": "<secret>",
  "client_name": "Posta",
  "redirect_uris": ["https://posta.indicestech.com/api/auth/eigen/callback"],
  "post_logout_redirect_uris": ["https://posta.indicestech.com/login"]
}
```

Posta on Railway: `NUXT_EIGEN_CLIENT_SECRET=<same secret>`,
`NUXT_SESSION_PASSWORD=<openssl rand -base64 32>`, `NUXT_STAFF_IDS=<your
account id>` (Eigen has no roles; these ids get Posta's staff pages).

## Cutover day, in this order

1. Report the import (no writes) and read the clash list:
   `MARKETX_DATABASE_URL=... node --env-file=.env scripts/import-marketx.ts`
2. Apply it: same command with `--apply`. First import was applied on
   2026-12-23 (75 accounts). A rerun adds new accounts and refreshes email,
   phone and password for accounts never used through Eigen; an account with
   any Eigen activity is never touched. Safe to repeat.
3. MarketX: set `EIGEN_ONLY=true` (Railway redeploys). That one switch:
   old sign-in endpoints answer 410 (password, phone code, Google/Facebook,
   register, register-seller, forgot/reset password, checkout code), old
   pages redirect to /user-login, which shows only "Continue with Indices
   Account", and checkout sends guests through Eigen with their basket kept.
   Signed-in people stay signed in.
4. Raise the mobile minimum version to the Eigen release.
5. Watch `audit_events` in Eigen and MarketX `LOGIN_BLOCKED` audit rows for
   "not migrated" refusals; each one is a clash to fix by hand.

## Rollback

Unset `EIGEN_ONLY` in MarketX (Railway redeploys). Everything old comes back
as it was; nothing was deleted. Keep `EIGEN_*` set so people who joined
through Eigen can still sign in (and `NUXT_PUBLIC_EIGEN_LOGIN=true` so the
button stays). Accounts created in Eigen during the window also exist in
MarketX with the same id, so nobody loses an account; only passwords set in
Eigen during the window are not known to MarketX.
