# ADR-0005: Native apps sign in through the system browser with PKCE

- **Status:** Accepted (2026-12-23)
- **Date:** 2026-10-30
- **Decision owners:** Joshua

## Context

The MarketX Flutter app has in-app login forms: it collects the password or
OTP itself and posts it to MarketX. Under Eigen, how should a native app get
tokens?

## Options considered

### Option A: App collects credentials and sends them to Eigen

This is OAuth's "password grant". Advantages: keeps today's UX.
Disadvantages: removed in OAuth 2.1; every app sees users' passwords;
Google sign-in and future methods (passkeys) cannot work this way.

### Option B: System browser + authorization code + PKCE (RFC 8252)

The app opens Eigen's login page in the system browser (Custom Tabs on
Android, ASWebAuthenticationSession on iOS). Eigen redirects back to the app
with a one-time code. The app proves it started the flow (PKCE: it sent a
hash of a secret first, now it sends the secret) and gets tokens.

Advantages: the standard for native apps; one login UI for every app; the
app never sees a password; Google works without a native SDK.
Disadvantages: a browser sheet slides up instead of an in-app form.

### Option C: "OAuth for First-Party Apps" (IETF draft)

Native UI with standard endpoints. Advantages: keeps native UX. Disadvantages:
still a draft; `oidc-provider` does not support it.

## Decision

Option B, with AppAuth (`flutter_appauth`) in the mobile app. Revisit
Option C when it becomes an RFC and the library supports it.

How MarketX does it (accepted 2026-12-23):

- The app runs only the browser half: it opens Eigen with PKCE and gets back
  a one-time code on `com.indicestech.marketx:/oauth`.
- The app sends the code and its PKCE verifier to MarketX, which swaps them
  at Eigen as the confidential client `marketx-mobile` and returns a normal
  MarketX session. The client secret stays on MarketX's server; the app never
  holds an Eigen token.
- Every app sign-in asks Eigen for `prompt=login`, so signing out of the app
  and back in can switch accounts on a shared phone.
- Web and mobile switch to Eigen on the same day (docs/CUTOVER.md), because
  they share MarketX's login endpoints.

## Revisit triggers

- The draft in Option C is published as an RFC.
- Measured login drop-off on mobile after the switch.
